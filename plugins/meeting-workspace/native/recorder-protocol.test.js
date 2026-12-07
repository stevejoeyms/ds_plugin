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
