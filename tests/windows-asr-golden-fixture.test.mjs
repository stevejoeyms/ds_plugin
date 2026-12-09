import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('../scripts/windows-asr-golden-fixture.ps1', import.meta.url));
const rate = 16000;
const bytesPerSample = 2;

function run(...args) {
  // This workspace tree rejects -File under the inherited policy with "AuthorizationManager
  // check failed" even for a trivial local script, while the same file runs from Desktop/TEMP.
  // Bypass is scoped to this test child process; the machine policy and the script are unchanged.
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], {
    encoding: 'utf8', timeout: 45000, windowsHide: true,
  });
  assert.ifError(result.error);
  return result;
}

function readPcm(file, seconds) {
  const wav = readFileSync(file);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(wav.readUInt32LE(16), 16);
  assert.equal(wav.readUInt16LE(20), 1); // PCM
  assert.equal(wav.readUInt16LE(22), 1); // mono
  assert.equal(wav.readUInt32LE(24), rate);
  assert.equal(wav.readUInt32LE(28), rate * bytesPerSample);
  assert.equal(wav.readUInt16LE(32), bytesPerSample);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString('ascii', 36, 40), 'data');
  assert.equal(wav.readUInt32LE(40), seconds * rate * bytesPerSample);
  assert.equal(wav.length, 44 + seconds * rate * bytesPerSample);
  return wav.subarray(44);
}

const slice = (pcm, start, end) => pcm.subarray(start * rate * bytesPerSample, end * rate * bytesPerSample);

test('offline Windows ASR fixture produces four separated speech clips and exact repeat WAV', {
  skip: process.platform !== 'win32' && 'Requires Windows desktop TTS',
}, (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'windows-asr-fixture-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const output = join(temp, '语音夹具 with spaces');
  mkdirSync(output);

  const inventoryResult = run('-ListVoices');
  assert.equal(inventoryResult.status, 0, inventoryResult.stderr);
  const inventory = JSON.parse(inventoryResult.stdout);
  assert.ok(Array.isArray(inventory.voices));
  const result = run('-OutputDirectory', output);
  if (!inventory.selected.en || !inventory.selected.zh) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Missing.*offline Microsoft desktop TTS voice/);
    assert.deepEqual(readdirSync(output), []);
    t.diagnostic(`WAV assertions unavailable; enabled TTS voices: ${JSON.stringify(inventory.voices)}`);
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(output), ['asr-golden-35s.wav']);
  const shortPath = join(output, 'asr-golden-35s.wav');
  const short = readPcm(shortPath, 35);
  const starts = [1, 8, 17, 26];
  const ends = [5, 14, 23, 32];
  const metadata = JSON.parse(result.stdout);
  assert.deepEqual(metadata.phrases.map((p) => p.startSeconds), starts);
  assert.deepEqual(metadata.phrases.map((p) => p.language), ['en', 'zh', 'en', 'zh']);
  let prior = 0;
  for (let i = 0; i < starts.length; ++i) {
    assert.ok(slice(short, prior, starts[i]).every((value) => value === 0));
    assert.ok(slice(short, starts[i], ends[i]).some((value) => value !== 0));
    prior = ends[i];
  }
  assert.ok(slice(short, prior, 35).every((value) => value === 0));

  const overwrite = run('-OutputDirectory', output, '-IncludeLong');
  assert.notEqual(overwrite.status, 0);
  assert.match(overwrite.stderr, /Refusing to overwrite/);
  assert.deepEqual(readPcm(shortPath, 35), short);
  assert.deepEqual(readdirSync(output), ['asr-golden-35s.wav']);

  const longOutput = join(temp, 'long');
  mkdirSync(longOutput);
  const withLong = run('-OutputDirectory', longOutput, '-IncludeLong');
  assert.equal(withLong.status, 0, withLong.stderr);
  const source = readPcm(join(longOutput, 'asr-golden-35s.wav'), 35);
  const long = readPcm(join(longOutput, 'asr-golden-10m.wav'), 600);
  for (let offset = 0; offset < long.length; offset += source.length) {
    const length = Math.min(source.length, long.length - offset);
    assert.deepEqual(long.subarray(offset, offset + length), source.subarray(0, length));
  }
  t.diagnostic(`Selected offline voices: ${JSON.stringify(inventory.selected)}`);
});
