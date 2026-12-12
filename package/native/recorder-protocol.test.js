import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { createRecorder } from '../recorder.js';
import { RECORDER_MESSAGES } from '../recorder-errors.js';

function fakeChild(respond) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => child.emit('close', null, 'SIGTERM');
  const output = (line) => child.stdout.write(line + '\n');
  child.stdin = new Writable({ write(chunk, _encoding, done) { respond(String(chunk).trim(), output, child); done(); } });
  return { child, output };
}

async function start(t, respond, nowRef = { value: 0 }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recorder-protocol-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { child, output } = fakeChild(respond);
  const recorder = createRecorder({ spawnSidecar: () => child, now: () => nowRef.value });
  await recorder.start(dir);
  return { dir, recorder, child, output };
}

test('telemetry, warnings and structured sidecar errors surface on health', async (t) => {
  const nowRef = { value: 0 };
  const { recorder, child, output } = await start(t, (command, emit) => {
    if (command === 'start') {
      emit('telemetry {"ms":0,"micRms":0.0100,"sysRms":0.0000,"diskFreeMb":42000,"riffPct":0.10,"micState":"ok","sysState":"ok"}');
      emit('warn RECORDER_DEVICE_DEGRADED microphone device unavailable; timeline padded with silence');
      emit('event {"type":"device-switched","track":"mic","resampled":true,"switches":1}');
      emit('recording 0');
    }
  });
  const health = recorder.health;
  assert.equal(health.state, 'healthy');
  assert.equal(health.telemetry.micRms, 0.01);
  assert.equal(health.telemetry.diskFreeMb, 42000);
  assert.deepEqual(health.warnings.map((item) => item.code), ['RECORDER_DEVICE_DEGRADED']);
  assert.equal(health.warnings[0].message, RECORDER_MESSAGES.RECORDER_DEVICE_DEGRADED);
  assert.equal(health.events.at(-1).type, 'device-switched');
  assert.equal(health.events.at(-1).resampled, true);

  // A fatal structured line beats the generic RECORDER_EXIT text on the way out.
  output('error RECORDER_DEVICE_LOST both endpoints lost for more than 15 seconds');
  child.emit('close', 1);
  await Promise.resolve();
  assert.equal(recorder.status, 'failed');
  assert.equal(recorder.health.code, 'RECORDER_DEVICE_LOST');
  assert.equal(recorder.health.message, RECORDER_MESSAGES.RECORDER_DEVICE_LOST);
});

test('a refused microphone start rejects with the structured permission code', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recorder-refused-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { child } = fakeChild((command, emit) => {
    if (command !== 'start') return;
    emit('error RECORDER_PERMISSION_DENIED microphone endpoint failed (HRESULT 0x80070005)');
    child.emit('close', 1);
  });
  const recorder = createRecorder({ spawnSidecar: () => child, now: () => 0 });
  await assert.rejects(recorder.start(dir), (error) => {
    assert.equal(error.code, 'RECORDER_PERMISSION_DENIED');
    assert.equal(error.message, RECORDER_MESSAGES.RECORDER_PERMISSION_DENIED);
    return true;
  });
  assert.equal(recorder.status, 'failed');
  assert.equal(recorder.health.code, 'RECORDER_PERMISSION_DENIED');
});

test('malformed or generic stderr never breaks the control loop', async (t) => {
  const nowRef = { value: 0 };
  const { recorder, output } = await start(t, (command, emit) => {
    if (command === 'start') emit('recording 0');
  });
  output('telemetry {not json');
  output('warn NOT_A_RECORDER_CODE ignored');
  output('event oops');
  output('heartbeat 1000');
  assert.equal(recorder.status, 'recording');
  assert.equal(recorder.health.telemetry, null);
  assert.deepEqual(recorder.health.warnings, []);
  assert.equal(recorder.elapsedMs(), 1000);
});

async function writeMockCapture(dir, elapsedMs) {
  const frames = Math.round(elapsedMs * 16000 / 1000);
  const dataBytes = frames * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0, 'ascii'); wav.writeUInt32LE(36 + dataBytes, 4); wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii'); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataBytes, 40);
  await fs.writeFile(path.join(dir, 'microphone.wav'), wav);
  await fs.writeFile(path.join(dir, 'system-playback.wav'), wav);
  await fs.writeFile(path.join(dir, 'recorder-checkpoint.json'), JSON.stringify({
    version: 1,
    status: 'stopped',
    reason: 'stop',
    elapsedMs,
    timeline: { clock: 'wasapi-qpc', segments: [] },
    tracks: [
      { id: 'mic', file: 'microphone.wav', encoding: 'pcm', channels: 1, sampleRate: 16000, bitsPerSample: 16, frames, capturedFrames: frames, paddingFrames: 0, silentFrames: 0 },
      { id: 'system', file: 'system-playback.wav', encoding: 'pcm', channels: 1, sampleRate: 16000, bitsPerSample: 16, frames, capturedFrames: frames, paddingFrames: 0, silentFrames: 0 },
    ],
  }));
}

test('two-stage pausing ack resolves fast, avoids stale, and transitions on delayed paused', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recorder-twostage-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const nowRef = { value: 0 };
  const statuses = [];
  let emitLine;
  const { child, output } = fakeChild((command, emit) => {
    emitLine = emit;
    if (command === 'start') emit('recording 0');
    if (command === 'pause') emit('pausing 1200');
    if (command === 'stop') {
      emit('stopping 1200');
      emit('stopped 1200');
      setTimeout(() => child.emit('close', 0), 10);
    }
  });
  const recorder = createRecorder({
    spawnSidecar: () => child,
    now: () => nowRef.value,
    onStatus: (evt) => statuses.push(evt),
  });
  await recorder.start(dir);
  await writeMockCapture(dir, 1200);

  const pauseRes = await recorder.pause();
  assert.equal(pauseRes.status, 'pausing');
  assert.equal(recorder.status, 'pausing');
  // Even if >6s passes during WASAPI Stop(), pausing is not flagged stale.
  nowRef.value += 7000;
  assert.equal(recorder.health.state, 'pausing');

  emitLine('paused 1200');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(recorder.status, 'paused');
  assert.ok(statuses.some((s) => s.status === 'pausing'));
  assert.ok(statuses.some((s) => s.status === 'paused'));

  const stopRes = await recorder.stop();
  assert.equal(stopRes.status, 'stopped');
});

test('stop preempts in-flight pausing without state regression', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recorder-preempt-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let emitLine;
  let acceptedStop = false;
  const { child } = fakeChild((command, emit) => {
    emitLine = emit;
    if (command === 'start') emit('recording 0');
    if (command === 'pause') emit('pausing 500');
    if (command === 'stop') {
      emit('stopping 500');
      setTimeout(() => {
        emit('paused 500');
        emit('stopped 500');
        setTimeout(() => child.emit('close', 0), 10);
      }, 20);
    }
  });
  const recorder = createRecorder({ spawnSidecar: () => child, now: () => 0 });
  await recorder.start(dir);
  await writeMockCapture(dir, 500);

  const p = await recorder.pause();
  assert.equal(p.status, 'pausing');
  const stopRes = await recorder.stop({ onAccepted: () => { acceptedStop = true; } });
  assert.equal(acceptedStop, true);
  assert.equal(stopRes.status, 'stopped');
  assert.equal(recorder.status, 'stopped');
});

test('endpoint-mismatch event and unsolicited disk-low pause update health and status', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recorder-disklow-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const statuses = [];
  const { recorder, output } = await start(t, (command, emit) => {
    if (command === 'start') {
      emit('event {"type":"endpoint-mismatch","track":"system"}');
      emit('recording 0');
    }
  });
  const recorder2Events = [];
  assert.ok(recorder.health.warnings.some((w) => w.code === 'RECORDER_ENDPOINT_MISMATCH'));

  const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'recorder-disklow2-'));
  t.after(() => fs.rm(dir2, { recursive: true, force: true }));
  const { child: c2, output: out2 } = fakeChild((cmd, emit) => {
    if (cmd === 'start') emit('recording 0');
  });
  const rec2 = createRecorder({ spawnSidecar: () => c2, now: () => 0, onStatus: (e) => recorder2Events.push(e) });
  await rec2.start(dir2);
  out2('warn RECORDER_DISK_LOW free space below 150 MiB; recording paused');
  out2('paused 3400');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(rec2.status, 'paused');
  assert.ok(rec2.health.warnings.some((w) => w.code === 'RECORDER_DISK_LOW'));
  assert.ok(recorder2Events.some((e) => e.status === 'paused' && e.elapsedMs === 3400));

  // Subsequent resume while disk is still low rejects with RECORDER_DISK_LOW without killing the sidecar.
  const { child: c3, output: out3 } = fakeChild((cmd, emit) => {
    if (cmd === 'start') emit('recording 0');
    if (cmd === 'resume') {
      emit('warn RECORDER_DISK_LOW free space below 150 MiB; recording paused');
      emit('paused 3400');
    }
    if (cmd === 'stop') {
      emit('stopping 3400');
      emit('stopped 3400');
      queueMicrotask(() => c3.emit('close', 0, null));
    }
  });
  const dir3 = await fs.mkdtemp(path.join(os.tmpdir(), 'recorder-disklow3-'));
  t.after(() => fs.rm(dir3, { recursive: true, force: true }));
  const rec3 = createRecorder({ spawnSidecar: () => c3, now: () => 0 });
  await rec3.start(dir3);
  out3('warn RECORDER_DISK_LOW free space below 150 MiB; recording paused');
  out3('paused 3400');
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(rec3.resume(), (err) => err.code === 'RECORDER_DISK_LOW');
  assert.equal(rec3.status, 'paused', 'rejected disk-low resume must keep recorder safely paused');
  await assert.rejects(rec3.stop(), /ENOENT|checkpoint/i); // confirms stop command reached sidecar cleanly without RECORDER_TIMEOUT
});
