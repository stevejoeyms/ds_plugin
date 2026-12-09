// Real Windows local-ASR run: verified official assets -> published version -> actual sherpa-onnx inference.
// Usage (repo root): node scripts/windows-asr-real-run.mjs
// Inputs:  ASR_ARCHIVE (default .gate/asr-import/sherpa-onnx-v1.12.23-win-x64-static.tar.bz2)
//          ASR_FIXTURE_WAV (default %TEMP%/mw-golden/asr-golden-35s.wav, built by scripts/windows-asr-golden-fixture.ps1)
// Outputs: mvp-evidence/windows-asr-real-run.json (commit-worthy copy: docs/evidence/windows-capsule-2026-12-09/)
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalAsrManager } from '../plugins/meeting-workspace/local-asr.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dataDir = resolve(root, '.gate/asr-real-data');
const provenance = process.env.ASR_ARCHIVE ?? resolve(root, '.gate/asr-import/sherpa-onnx-v1.12.23-win-x64-static.tar.bz2');
const wav = process.env.ASR_FIXTURE_WAV ?? join(process.env.TEMP, 'mw-golden', 'asr-golden-35s.wav');
const report = { scope: 'real Windows local ASR (plugin manager, verified assets)', status: 'fail' };

await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
await mkdir(dataDir, { recursive: true });

const manager = createLocalAsrManager({ root: dataDir });
const started = manager.startDownload({ localPath: provenance });
report.started = { started: started.started, phase: started.phase };

const deadline = Date.now() + 10 * 60 * 1000;
let snap;
for (;;) {
  snap = manager.status();
  if (['ready', 'failed', 'cancelled', 'unavailable'].includes(snap.phase)) break;
  if (Date.now() > deadline) throw new Error('prepare timed out at ' + snap.phase);
  await new Promise(r => setTimeout(r, 500));
}
report.prepare = { phase: snap.phase, reason: snap.reason ?? null, assetId: snap.assetId ?? null };
if (snap.phase !== 'ready') {
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = 1;
} else {
  const pinned = await manager.pinVersion();
  report.pinned = pinned.id;
  const bytes = await readFile(wav);
  const t = Date.now();
  const text = await pinned.transcribeWavBytes(bytes, new AbortController().signal);
  report.inference = {
    elapsedMs: Date.now() - t,
    textChars: text.length,
    sha256OfText: createHash('sha256').update(text).digest('hex'),
    keywords: ['ready', '日程', 'budget', '开会'].filter(k => text.includes(k)),
  };
  // Redacted sample: first 120 chars only, no audio content beyond the synthetic fixture.
  report.sample = text.slice(0, 120);
  await writeFile(join(dataDir, 'transcript-sample.txt'), text + '\n');
  report.status = report.inference.keywords.length === 4 ? 'pass' : 'fail';
  await mkdir(resolve(root, 'mvp-evidence'), { recursive: true });
  await writeFile(resolve(root, 'mvp-evidence', 'windows-asr-real-run.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'pass') process.exitCode = 1;
}
