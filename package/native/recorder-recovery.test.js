import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createRecorder, recoverRecording } from '../recorder.js';

async function fixture(t, { status = 'recording', captured = [3, 0], corruptSystem = false } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meeting-recovery-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const tracks = ['microphone.wav', 'system-playback.wav'].map((file, i) => ({
    id: i ? 'system' : 'mic', file, sampleRate: i ? 16000 : 8000, channels: i ? 2 : 1,
    bitsPerSample: i ? 32 : 8, encoding: i ? 'ieee-float' : 'pcm', frames: i ? 6 : 3,
    capturedFrames: captured[i], paddingFrames: (i ? 6 : 3) - captured[i], silentFrames: 0,
  }));
  for (const meta of tracks) {
    const isFloat = meta.encoding === 'ieee-float';
    const dataOffset = isFloat ? 80 : 44;
    const align = meta.channels * meta.bitsPerSample / 8;
    const wav = Buffer.alloc(dataOffset + (meta.frames + 2) * align);
    wav.write('RIFF', 0); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(isFloat ? 40 : 16, 16);
    wav.writeUInt16LE(isFloat ? 0xfffe : 1, 20);
    wav.writeUInt16LE(meta.channels, 22); wav.writeUInt32LE(meta.sampleRate, 24);
    wav.writeUInt32LE(meta.sampleRate * align, 28); wav.writeUInt16LE(align, 32);
    wav.writeUInt16LE(meta.bitsPerSample, 34);
    if (isFloat) {
      wav.writeUInt16LE(22, 36); wav.writeUInt16LE(32, 38); wav.writeUInt32LE(3, 40);
      Buffer.from('0300000000001000800000aa00389b71', 'hex').copy(wav, 44);
      wav.write('fact', 60); wav.writeUInt32LE(4, 64);
    }
    wav.write('data', dataOffset - 8);
    wav.fill(153, dataOffset, dataOffset + meta.frames * align);
    wav.fill(222, dataOffset + meta.frames * align);
    await fs.writeFile(path.join(dir, meta.file + '.partial'), corruptSystem && isFloat ? wav.subarray(0, 80) : wav);
  }
  const timeline = { clock: 'wasapi-qpc', pausePolicy: 'remove-paused-time', segments: [
    { startMs: 0, endMs: 0.125, wallStartMs: 0, wallEndMs: 0.125 },
    { startMs: 0.125, endMs: 0.375, wallStartMs: 5000, wallEndMs: 5000.25 },
  ] };
  await fs.writeFile(path.join(dir, 'recorder-checkpoint.json'), JSON.stringify({ version: 1, status,
    reason: status === 'stopped' ? 'stop' : 'checkpoint', elapsedMs: 0.375, timeline, tracks }));
  return { dir, timeline };
}

test('repairs mixed-rate originals, truncates uncommitted bytes and is repeatable', async t => {
  const { dir, timeline } = await fixture(t);
  const result = await recoverRecording(dir);
  assert.equal(result.status, 'recovered');
  assert.deepEqual(result.timeline, timeline);
  assert.equal(result.elapsedMs, 0.375);
  assert.deepEqual(result.tracks.map(track => track.id), ['mic', 'system']);
  assert.ok(result.tracks.every(track => path.isAbsolute(track.path)));
  assert.match(result.diagnostics.join(';'), /system: no WASAPI frames/);
  const [mic, system] = await Promise.all(result.tracks.map(track => fs.readFile(track.path)));
  assert.equal(mic.readUInt32LE(4), mic.length - 8);
  assert.equal(mic.readUInt32LE(40), 3);
  assert.deepEqual([...mic.subarray(44)], [153, 153, 153, 0]);
  assert.equal(system.readUInt32LE(4), system.length - 8);
  assert.equal(system.readUInt32LE(68), 6);
  assert.equal(system.readUInt32LE(76), 48);
  assert.ok(system.subarray(80).every(byte => byte === 153));
  assert.deepEqual(await recoverRecording(dir), result);
});

test('salvages a validated track when the peer file is truncated', async t => {
  const { dir } = await fixture(t, { status: 'stopped', corruptSystem: true });
  const result = await recoverRecording(dir);
  assert.equal(result.status, 'recovered');
  assert.deepEqual(result.tracks.map(track => track.id), ['mic']);
  assert.match(result.diagnostics.join(';'), /system: WAV is shorter/);
});

test('explicit stop checkpoint with valid tracks publishes a stopped recording', async t => {
  const { dir } = await fixture(t, { status: 'stopped', captured: [3, 6] });
  const result = await recoverRecording(dir);
  assert.equal(result.status, 'stopped');
  assert.deepEqual(result.diagnostics, []);
});

test('rejects padding-only checkpoints without publishing files', async t => {
  const { dir } = await fixture(t, { captured: [0, 0] });
  await assert.rejects(recoverRecording(dir), { code: 'RECORDER_NO_TRACKS' });
  await assert.rejects(fs.access(path.join(dir, 'microphone.wav')), { code: 'ENOENT' });
});

test('host abort prevents start before any capture process is spawned', async () => {
  const recorder = createRecorder({ signal: AbortSignal.abort() });
  await assert.rejects(recorder.start(undefined), { code: 'RECORDER_ABORTED' });
  assert.equal(recorder.active, false);
  assert.equal(recorder.elapsedMs(), 0);
});
