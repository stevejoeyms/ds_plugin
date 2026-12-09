import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transcribeTracks } from '../plugins/meeting-workspace/host-engine.js';

function wave(seconds) {
  const size = seconds * 16000 * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF'); wav.writeUInt32LE(size + 36, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(size, 40); return wav;
}

const A = 'a'.repeat(64), B = 'b'.repeat(64);
test('plugin ASR persists its selected asset before inference and resumes on the old asset after publication', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'asr-version-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fixture.wav');
  await writeFile(path, wave(21));
  let current = A, checkpoint, count = 0, available = new Set([A, B]);
  const used = [];
  function localAsr() {
    return { supported: true, async pinVersion(requested) {
      const id = requested ?? current;
      if (!available.has(id)) throw new Error('locked asset missing');
      return { id, async transcribeWavBytes() {
        assert.equal(checkpoint?.assetId, id, 'persisted lock before invoking CLI');
        used.push(id); return `word${++count}`;
      } };
    } };
  }
  const request = () => ({ tracks: [{ id: 'test', path }], settings: { asrProvider: 'sensevoice-local' }, localAsr: localAsr() });
  const persist = async cp => { checkpoint = structuredClone(cp); };
  await assert.rejects(transcribeTracks({}, { ...request(), saveCheckpoint: async cp => {
    await persist(cp);
    if (cp.next === 1) { current = B; throw new Error('restart'); }
  } }), /restart/);
  const persisted = checkpoint;
  assert.equal(persisted.assetId, A);
  const hostNowPresent = { get: () => ({ snapshot: () => ({ providers:[{ id:'sensevoice-local', location:'host-local' }] }), async transcribe() { assert.fail('locked job must not switch routes'); } }) };
  assert.match(await transcribeTracks(hostNowPresent, { ...request(), checkpoint: persisted, saveCheckpoint: persist }), /word1.*\n.*word2.*\n.*word3/);
  assert.deepEqual(used, [A, A, A]);
  await transcribeTracks({}, { ...request(), saveCheckpoint: persist });
  assert.deepEqual(used, [A, A, A, B, B, B]);
  await assert.rejects(transcribeTracks({}, { ...request(), checkpoint: { ...persisted, assetId: undefined }, saveCheckpoint: persist }), /检查点/);
  available.delete(A);
  await assert.rejects(transcribeTracks({}, { ...request(), checkpoint: persisted, saveCheckpoint: persist }), /locked asset missing/);
  assert.deepEqual(used, [A, A, A, B, B, B]);
});
