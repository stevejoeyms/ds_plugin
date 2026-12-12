import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { createRecorder } from '../recorder.js';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recorder-health-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let now = 0, stopRequested;
  const stopSeen = new Promise(resolve => { stopRequested = resolve; });
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => child.emit('close', null, 'SIGTERM');
  const output = line => child.stdout.write(line + '\n');
  child.stdin = new Writable({ write(chunk, _encoding, done) {
    switch (String(chunk).trim()) {
      case 'start': output('recording 0'); break;
      case 'pause': output('heartbeat 1000'); output('paused 1000'); break;
      case 'resume': output('recording 1000'); break;
      case 'stop': stopRequested(); break;
      default: assert.fail('Unexpected sidecar command');
    }
    done();
  }});
  const recorder = createRecorder({ spawnSidecar: () => child, now: () => now });
  await recorder.start(dir);
  return { dir, recorder, output, child, stopSeen, advance: ms => { now += ms; } };
}

test('missing or regressing recording heartbeats are stale; fresh commit restores health', async t => {
  const { recorder, child, output, advance } = await fixture(t);
  assert.equal(recorder.status, 'recording');
  assert.equal(recorder.health.state, 'healthy');
  advance(6000);
  assert.equal(recorder.health.code, 'RECORDER_HEARTBEAT_STALE');
  assert.equal(recorder.health.lastHeartbeatAgeMs, null);
  assert.equal(recorder.elapsedMs(), 0);
  assert.equal(recorder.active, true);
  await assert.rejects(recorder.pause(), { code: 'RECORDER_HEARTBEAT_STALE' });
  output('heartbeat 1000');
  assert.equal(recorder.status, 'recording');
  advance(5999);
  output('heartbeat 999');
  advance(1);
  assert.equal(recorder.status, 'stale');
  assert.equal(recorder.health.lastHeartbeatAgeMs, 6000);
  assert.equal(recorder.elapsedMs(), 1000);
  output('heartbeat 2000');
  assert.equal(recorder.health.committedElapsedMs, 2000);
  assert.equal(recorder.status, 'recording');
  child.stderr.write('Recorder checkpoint publication failed (Windows error 32)');
  child.emit('close', 1);
  await Promise.resolve();
  assert.equal(recorder.status, 'failed');
  assert.equal(recorder.active, false);
  assert.equal(recorder.elapsedMs(), 2000);
  assert.equal(recorder.health.code, 'RECORDER_EXIT');
  assert.match(recorder.health.message, /Windows error 32/);
});

test('a paused recorder stays healthy with heartbeats at the same committed cursor', async t => {
  const { recorder, child, output, advance } = await fixture(t);
  await recorder.pause();
  advance(5000);
  output('heartbeat 1000');
  advance(5000);
  assert.equal(recorder.status, 'paused');
  assert.equal(recorder.elapsedMs(), 1000);
  await recorder.resume();
  assert.equal(recorder.status, 'recording');
  await recorder.pause();
  advance(6000);
  assert.equal(recorder.status, 'stale');
  assert.equal(recorder.elapsedMs(), 1000);
  child.emit('close', 1);
});

async function syntheticCheckpoint(dir) {
  const tracks = ['microphone.wav', 'system-playback.wav'].map((file, i) => ({
    id: i ? 'system' : 'mic', file, frames: 8, capturedFrames: 8, paddingFrames: 0,
    silentFrames: 0, sampleRate: 8000, channels: 1, bitsPerSample: 8, encoding: 'pcm',
  }));
  for (const { file } of tracks) {
    const wav = Buffer.alloc(60);
    wav.write('RIFF', 0); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36);
    await fs.writeFile(path.join(dir, file + '.partial'), wav);
  }
  const checkpoint = { version: 1, status: 'recording', reason: 'checkpoint', elapsedMs: 1,
    timeline: { clock: 'wasapi-qpc', segments: [] }, tracks };
  const file = path.join(dir, 'recorder-checkpoint.json');
  await fs.writeFile(file, JSON.stringify(checkpoint));
  await fs.writeFile(file + '.0123456789abcdef0123456789abcdef.tmp', JSON.stringify({ ...checkpoint, elapsedMs: 2 }));
}

test('stale stop waits for child closure and salvages only the published manifest', async t => {
  const { recorder, child, dir, output, advance, stopSeen } = await fixture(t);
  await syntheticCheckpoint(dir);
  output('heartbeat 1');
  advance(6000);
  await assert.rejects(recorder.recover(dir), /still active/);
  await assert.rejects(recorder.start(dir), /already active/);
  const stopped = recorder.stop();
  await stopSeen;
  assert.equal(recorder.status, 'stopping');
  assert.equal(recorder.active, true);
  output('stopped 2'); // A control ack alone is not a file commit or proof the owner is gone.
  await Promise.resolve();
  assert.equal(recorder.status, 'stopping');
  assert.equal(recorder.active, true);
  await assert.rejects(fs.access(path.join(dir, 'microphone.wav')), { code: 'ENOENT' });
  child.emit('close', 1);
  const result = await stopped;
  assert.equal(result.status, 'recovered');
  assert.equal(result.elapsedMs, 1);
  assert.equal(recorder.elapsedMs(), 1);
  assert.equal(recorder.active, false);
  assert.match(result.diagnostics.join(' '), /Salvaged from recording checkpoint/);
  assert.equal((await fs.stat(path.join(dir, 'microphone.wav'))).size, 52);
  assert.equal(await recorder.stop(), result);
});
