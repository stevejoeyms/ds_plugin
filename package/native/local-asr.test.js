import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESTIMATED_TOTAL_BYTES, createLocalAsrManager, validateLocalPath, validateMirrorUrl } from '../local-asr.js';
import { DEFAULT_RELEASE_BASE, TRUSTED_ASR_ASSETS } from '../asr-assets.js';

const asset = TRUSTED_ASR_ASSETS[0];

// Intranets that reach GitHub but not HuggingFace download the CLI straight from the plugin's
// own prerelease. The trusted manifest is unchanged: same bytes, same hashes, one more source.
test('download budget counts the direct CLI, not the archive it used to be extracted from', () => {
  const archiveTotal = asset.model.size + asset.tokens.size + asset.archive.size;
  assert.equal(asset.exe.url, `${DEFAULT_RELEASE_BASE}/sherpa-onnx-offline.exe`);
  assert.equal(DEFAULT_RELEASE_BASE, 'https://github.com/stevejoeyms/dsh_package/releases/download/asr-sensevoice-int8-v1');
  assert.equal(ESTIMATED_TOTAL_BYTES, asset.model.size + asset.tokens.size + asset.exe.size);
  assert.ok(ESTIMATED_TOTAL_BYTES < archiveTotal / 1.5, 'the 197 MB archive must no longer be part of the download');
});

test('an older release record without a direct CLI link keeps its archive-only shape', () => {
  assert.equal(TRUSTED_ASR_ASSETS[1].exe.url, '');
});

// A tiny trusted manifest with the same release URL shape: the fake network serves exactly
// these bytes, so the whole prepare succeeds without touching the network or a 240 MB model.
const sha256 = value => createHash('sha256').update(value).digest('hex');
const releaseBase = DEFAULT_RELEASE_BASE + '/';
const record = (name, url = releaseBase + name) => { const bytes = new TextEncoder().encode('fixture:' + name); return { url, size: bytes.length, sha256: sha256(bytes) }; };
// Smallest buffer that passes the x64 PE gate (MZ, e_lfanew, PE signature, machine, optional header).
const peX64 = () => {
  const file = Buffer.alloc(96);
  file.write('MZ', 0, 'ascii'); file.writeUInt32LE(64, 0x3c); file.write('PE\0\0', 64, 'ascii');
  file.writeUInt16LE(0x8664, 68); file.writeUInt16LE(2, 70); file.writeUInt16LE(0x0002, 86);
  file.writeUInt16LE(0x00f0, 84); file.writeUInt16LE(0x020b, 88);
  return file;
};
const FIXTURE = Object.freeze([{
  model: record('model.int8.onnx'), tokens: record('tokens.txt'),
  exe: { url: releaseBase + 'sherpa-onnx-offline.exe', size: 96, sha256: sha256(peX64()) },
  archive: { name: 'fixture-v1-win-x64-static.tar.bz2', provenance: '', url: 'https://example.invalid/fixture.tar.bz2',
    size: 1024, sha256: 'ab'.repeat(32), member: 'fixture-v1-win-x64-static/bin/sherpa-onnx-offline.exe' },
}]);
const served = url => {
  for (const name of ['model.int8.onnx', 'tokens.txt']) if (url === releaseBase + name) return new TextEncoder().encode('fixture:' + name);
  if (url === releaseBase + 'sherpa-onnx-offline.exe') return peX64();
  return new Uint8Array(1); // any other candidate is the wrong size and is rejected
};
const settle = async (manager, timeoutMs = 8000) => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { phase } = manager.status();
    if (['failed', 'ready', 'cancelled'].includes(phase)) return phase;
    if (Date.now() > until) throw new Error('prepare did not settle; phase=' + phase);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

test('online prepare takes the model and the CLI from the release and never touches the archive', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-asr-test-'));
  const requested = [];
  let extracted = 0;
  const fetchFn = async url => {
    requested.push(String(url));
    return new Response(served(String(url)), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  };
  try {
    const manager = createLocalAsrManager({ root, platform: 'win32', arch: 'x64', fetchFn, assets: FIXTURE,
      execFileFn: async () => { extracted++; return { stdout: '', stderr: '' }; } });
    manager.startDownload({});
    assert.equal(await settle(manager), 'ready');
    assert.equal(extracted, 0, 'a direct CLI download must never run the archive extractor');
    assert.ok(!requested.some(url => url.endsWith('.tar.bz2')), 'no archive request');
    assert.deepEqual(requested, ['model.int8.onnx', 'tokens.txt', 'sherpa-onnx-offline.exe'].map(name => releaseBase + name),
      'the release is the first source and each asset is fetched once, in order');
    const dir = join(root, 'local-asr', 'versions', manager.status().assetId);
    assert.deepEqual((await readdir(dir)).sort(), ['model.int8.onnx', 'sherpa-onnx-offline.exe', 'tokens.txt']);
    assert.ok((await readFile(join(dir, 'sherpa-onnx-offline.exe'))).equals(peX64()), 'the CLI is stored exactly as downloaded');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a custom mirror is tried before the release and remains optional', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-asr-test-'));
  const requested = [];
  const fetchFn = async url => {
    requested.push(String(url));
    return new Response(served(String(url)), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  };
  try {
    const manager = createLocalAsrManager({ root, platform: 'win32', arch: 'x64', fetchFn, assets: FIXTURE, execFileFn: async () => ({ stdout: '', stderr: '' }) });
    manager.startDownload({ mirrorUrl: 'https://mirror.internal/models' });
    assert.equal(await settle(manager), 'ready');
    assert.equal(requested[0], 'https://mirror.internal/models/model.int8.onnx');
    assert.ok(requested.includes(releaseBase + 'model.int8.onnx'), 'a wrong mirror answer falls through to the release');
    assert.ok(requested.includes(releaseBase + 'sherpa-onnx-offline.exe'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('mirror and local-path validation stays strict', () => {
  assert.equal(validateMirrorUrl('https://mirror.internal/models/'), 'https://mirror.internal/models');
  assert.equal(validateMirrorUrl('http://mirror.internal/models'), null, 'plain HTTP is only for loopback');
  assert.equal(validateMirrorUrl('http://127.0.0.1:8080/models'), 'http://127.0.0.1:8080/models');
  assert.equal(validateMirrorUrl('https://user:pass@mirror.internal/models'), null);
  assert.ok(validateLocalPath(process.platform === 'win32' ? 'C:\x5cmodels\x5csensevoice' : '/models/sensevoice'));
  assert.equal(validateLocalPath('relative\x5cpath'), null);
});
