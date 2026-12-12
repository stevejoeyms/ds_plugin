import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRecorder, recoverRecording } from '../recorder.js';

// Real sidecar round trip on Windows: start → stop → finalize through the production path.
// The fake-sidecar tests never read a checkpoint written by the C# recorder, which is exactly
// how the follow-every-output metadata could produce an unparseable checkpoint and make every
// stop fail in finalization without a single unit test noticing.
// Skipped off Windows, without a usable audio endpoint, or with MEETING_TEST_HARDWARE=0.
const hardware = process.platform === 'win32' && process.env.MEETING_TEST_HARDWARE !== '0';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('real recorder: start → stop writes a parseable checkpoint and finalizes', { skip: hardware ? false : 'needs Windows audio endpoints', timeout: 120000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'recorder-roundtrip-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const recorder = createRecorder();
  try {
    await recorder.start(dir, {});
  } catch (error) {
    // A machine with no capture endpoint has nothing to round-trip.
    if (error?.code === 'RECORDER_NO_DEVICE') { t.skip('no audio endpoint on this machine'); return; }
    throw error;
  }
  await sleep(1800);
  const stopped = await recorder.stop();
  assert.equal(stopped.status, 'stopped');
  assert.ok(stopped.tracks.length === 2, 'both tracks finalize');

  const checkpoint = JSON.parse(await readFile(join(dir, 'recorder-checkpoint.json'), 'utf8'));
  assert.equal(checkpoint.status, 'stopped');
  assert.equal(checkpoint.reason, 'stop');
  for (const track of checkpoint.tracks) {
    assert.equal(typeof track.targetFormat, 'string');
    assert.equal(typeof track.sourceFormat, 'string');
    assert.equal(track.paddingFrames, track.frames - track.capturedFrames);
  }
  // Without a pinned device the system track follows every output and reports which ones.
  const system = checkpoint.tracks.find((track) => track.id === 'system');
  assert.equal(system.captureMode, 'all-outputs');
  assert.ok(Array.isArray(system.outputs) && system.outputs.length > 0, 'followed outputs are listed');
  for (const output of system.outputs) assert.equal(typeof output.name, 'string');

  // The finalized WAVs are regular files and a second pass over the directory is a no-op recovery.
  const recovered = await recoverRecording(dir);
  assert.equal(recovered.status, 'stopped');
  assert.deepEqual(recovered.tracks.map((track) => track.id), ['mic', 'system']);
});
