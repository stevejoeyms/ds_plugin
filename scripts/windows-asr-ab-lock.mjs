// Real A->B model lock: import v1.12.23 (A), interrupt a job, import v1.12.21 (B),
// then prove the interrupted job resumes on A while a new job uses B.
// Usage (repo root): node scripts/windows-asr-ab-lock.mjs
// Inputs:  ASR_ARCHIVE_A (default .gate/asr-import/sherpa-onnx-v1.12.23-win-x64-static.tar.bz2)
//          ASR_ARCHIVE_B (default .gate/asr-import-b/sherpa-onnx-v1.12.21-win-x64-static.tar.bz2)
//          ASR_FIXTURE_WAV (default %TEMP%/mw-golden/asr-golden-35s.wav)
// Outputs: mvp-evidence/windows-asr-ab-lock.json
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalAsrManager } from '../plugins/meeting-workspace/local-asr.js';
import { transcribeTracks } from '../plugins/meeting-workspace/host-engine.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dataDir = resolve(root, '.gate/asr-ab-data');
const a = process.env.ASR_ARCHIVE_A ?? resolve(root, '.gate/asr-import/sherpa-onnx-v1.12.23-win-x64-static.tar.bz2');
const b = process.env.ASR_ARCHIVE_B ?? resolve(root, '.gate/asr-import-b/sherpa-onnx-v1.12.21-win-x64-static.tar.bz2');
const wavPath = process.env.ASR_FIXTURE_WAV ?? join(process.env.TEMP, 'mw-golden', 'asr-golden-35s.wav');
const report = { scope: 'real A->B asset lock (plugin manager + host-engine)', status: 'fail' };

await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
await mkdir(dataDir, { recursive: true });
const manager = createLocalAsrManager({ root: dataDir });

async function prepare(path) {
  manager.startDownload({ localPath: path });
  for (let i = 0; i < 1200; i++) {
    const s = manager.status();
    if (s.phase === 'ready') return s.assetId;
    if (['failed', 'cancelled'].includes(s.phase)) throw new Error('prepare ' + s.phase + ' ' + (s.reason ?? '') + ' ' + (s.errorMessage ?? ''));
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('prepare timeout');
}

const idA = await prepare(a);
report.assetA = idA;
if ((await manager.pinVersion()).id !== idA) throw new Error('pin did not return A');
const wav = await readFile(wavPath);

let interrupted;
try {
  await transcribeTracks({}, {
    tracks: [{ id: 'golden', path: wavPath }],
    settings: { asrProvider: 'sensevoice-local', mixTracks: true },
    localAsr: manager,
    saveCheckpoint: async (cp) => {
      if (cp.next === 1) { interrupted = structuredClone({ ...cp, lines: [...cp.lines] }); throw new Error('synthetic restart'); }
    },
  });
  throw new Error('expected interruption');
} catch (err) {
  if (err.message !== 'synthetic restart') throw err;
}
report.lockedCheckpoint = { version: interrupted.version, assetId: interrupted.assetId, next: interrupted.next, total: interrupted.total };
if (interrupted.assetId !== idA) throw new Error('checkpoint did not pin A');

const idB = await prepare(b);
report.assetB = idB;
if (idB === idA) throw new Error('version did not change');
report.currentAfterB = manager.status().assetId;

const resumed = await transcribeTracks({}, {
  tracks: [{ id: 'golden', path: wavPath }],
  settings: { asrProvider: 'sensevoice-local', mixTracks: true },
  localAsr: manager,
  checkpoint: interrupted,
  saveCheckpoint: async () => {},
});
report.resumedLines = resumed.split('\n').length;

let freshLines = 0;
await transcribeTracks({}, {
  tracks: [{ id: 'golden', path: wavPath }],
  settings: { asrProvider: 'sensevoice-local', mixTracks: true },
  localAsr: manager,
  saveCheckpoint: async (cp) => { freshLines = cp.lines.length; },
});
if (manager.status().assetId !== idB) throw new Error('new job did not use B');
report.newJobAsset = manager.status().assetId;
report.freshLines = freshLines;

const pinA2 = await manager.pinVersion(idA);
const probe = Buffer.from(wav);
probe.writeUInt32LE(3200, 40);
probe.writeUInt32LE(3236, 4);
await pinA2.transcribeWavBytes(probe.subarray(0, 44 + 3200), new AbortController().signal);
report.oldVersionStillUsable = true;

let rejected = false;
let legacyMessage = '';
try {
  await transcribeTracks({}, {
    tracks: [{ id: 'golden', path: wavPath }],
    settings: { asrProvider: 'sensevoice-local', mixTracks: true },
    localAsr: manager,
    checkpoint: { version: 1, key: 'x', next: 1, lines: ['legacy'] },
    saveCheckpoint: async () => {},
  });
} catch (err) { rejected = /检查点/.test(err.message); legacyMessage = err.message; }
report.legacyRejected = rejected;
report.legacyMessage = legacyMessage;

report.status = rejected && report.resumedLines === 4 && report.freshLines === 4 ? 'pass' : 'fail';
await mkdir(resolve(root, 'mvp-evidence'), { recursive: true });
await writeFile(resolve(root, 'mvp-evidence', 'windows-asr-ab-lock.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
if (report.status !== 'pass') process.exitCode = 1;
