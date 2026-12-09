import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, win32 } from 'node:path';
import test from 'node:test';
import { createLocalAsrManager, parseSherpaOutput, validateLocalPath, validateMirrorUrl } from '../plugins/meeting-workspace/local-asr.js';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const metadata = (bytes) => ({ size: bytes.length, sha256: sha256(bytes) });
const model = Buffer.from('trusted model bytes');
const tokens = Buffer.from('trusted tokens');
const pe = (machine = 0x8664, variant = 0) => {
  const exe = Buffer.alloc(512, variant);
  exe.write('MZ');
  exe.writeUInt32LE(128, 0x3c);
  exe.write('PE\0\0', 128);
  exe.writeUInt16LE(machine, 132);
  exe.writeUInt16LE(240, 148);
  exe.writeUInt16LE(0x22, 150);
  exe.writeUInt16LE(0x20b, 152);
  return exe;
};
function fixture(version, exe = pe(), archive = Buffer.from(`trusted archive ${version}`)) {
  const name = `sherpa-${version}.tar.bz2`;
  return {
    exe, archive,
    asset: {
      model: { ...metadata(model), url: 'https://upstream.example/model.int8.onnx' },
      tokens: { ...metadata(tokens), url: 'https://upstream.example/tokens.txt' },
      exe: metadata(exe),
      archive: { ...metadata(archive), name, url: `https://upstream.example/${name}`, member: `${version}/bin/sherpa-onnx-offline.exe` },
    },
  };
}
const alpha = fixture('A');
const beta = fixture('B', pe(0x8664, 1));
const tarPath = 'C:\\Windows\\System32\\tar.exe';
const response = (bytes, headers = {}) => new Response(bytes, { headers });

function terminal(manager, phases = ['ready', 'failed', 'cancelled']) {
  return new Promise((resolve) => {
    const finish = (snap) => {
      if (phases.includes(snap.phase)) {
        unsubscribe();
        resolve(snap);
      }
    };
    const unsubscribe = manager.subscribe(finish);
    finish(manager.status());
  });
}

async function setup(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'mw-local-asr-中文-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const assets = options.assets ?? [alpha.asset, beta.asset];
  const fetches = [];
  const calls = [];
  const tar = async (_cmd, args) => {
    const [, archivePath, ...rest] = args;
    const selected = basename(archivePath) === beta.asset.archive.name ? beta : (options.selected ?? alpha);
    const member = selected.asset.archive.member;
    if (args[0] === '-tf') return { stdout: `${member}\n` };
    if (args[0] === '-tvf') return { stdout: `-rwxr-xr-x  0 runneradmin 197121 ${selected.exe.length} Jan 15  2026 ${member}\n` };
    assert.deepEqual(rest.slice(2), [member]);
    assert.equal(rest[0], '-C');
    const path = join(rest[1], member);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, selected.exe);
    return { stdout: '' };
  };
  const config = {
    root: dir, platform: 'win32', arch: 'x64', systemRoot: 'C:\\Windows', assets,
    fetchFn: async (url, init) => {
      fetches.push(url);
      if (options.fetchFn) return options.fetchFn(url, init);
      const selected = options.selected ?? alpha;
      if (url.endsWith('/model.int8.onnx')) return response(model);
      if (url.endsWith('/tokens.txt')) return response(tokens, { 'content-encoding': 'gzip', 'content-length': '5' });
      if (url.endsWith(`/${selected.asset.archive.name}`)) return response(selected.archive);
      assert.fail(`Unexpected URL ${url}`);
    },
    execFileFn: async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (cmd === tarPath) return (options.tar ?? tar)(cmd, args, opts);
      assert.equal(basename(cmd), 'sherpa-onnx-offline.exe');
      if (options.infer) return options.infer(cmd, args, opts);
      return { stdout: '', stderr: 'Logging setup...\n{"text":"本机转写"}\nElapsed seconds: 0.1' };
    },
    ...options.config,
  };
  return { dir, calls, fetches, manager: createLocalAsrManager(config), reload: () => createLocalAsrManager(config) };
}

async function files(root, exe) {
  await mkdir(root, { recursive: true });
  await Promise.all([
    writeFile(join(root, 'model.int8.onnx'), model),
    writeFile(join(root, 'tokens.txt'), tokens),
    writeFile(join(root, 'sherpa-onnx-offline.exe'), exe),
  ]);
}

const mirror = { mirrorUrl: 'https://mirror.example/asr' };

test('path/URL validation and quiet JSON parser', () => {
  assert.equal(validateMirrorUrl('https://modelscope.cn/models/test/'), 'https://modelscope.cn/models/test');
  assert.equal(validateMirrorUrl('http://127.0.0.1:8080/mirror'), 'http://127.0.0.1:8080/mirror');
  for (const url of ['http://remote.example/mirror', 'file:///etc/passwd', 'https://user:pass@example.com/a', 'https://example.com/a#frag']) {
    assert.equal(validateMirrorUrl(url), null);
  }
  const path = join(tmpdir(), '合法 路径');
  assert.equal(validateLocalPath(`  "${path}"  `), path);
  assert.equal(validateLocalPath(`'${path}'`), path);
  for (const value of ['relative/path', '\\\\.\\PhysicalDrive0', `${path}\x00`, `"${path}'`]) assert.equal(validateLocalPath(value), null);
  assert.equal(parseSherpaOutput('Creating recognizer...\n{"text":"你好 world"}\nDone'), '你好 world');
  assert.equal(parseSherpaOutput('startup log', 'chunk.wav\n{"text":"   "}\nElapsed seconds: 0.12'), '');
  assert.equal(parseSherpaOutput('', '{"text":"来自 stderr 的识别结果"}'), '来自 stderr 的识别结果');
  assert.equal(parseSherpaOutput('会议纪要对齐测试'), '会议纪要对齐测试');
});

test('only Windows x64 is supported', () => {
  for (const [platform, arch] of [['darwin', 'x64'], ['win32', 'arm64'], ['win32', 'ia32']]) {
    const manager = createLocalAsrManager({ platform, arch });
    assert.equal(manager.supported, false);
    assert.equal(manager.status().phase, 'unavailable');
    assert.throws(() => manager.startDownload(), /Windows x64/);
  }
});

test('mirror bytes, absolute System32 tar, immutable pin, and ASCII inference argv in Chinese directory', async (t) => {
  const { dir, manager, calls } = await setup(t);
  assert.equal(manager.startDownload(mirror).started, true);
  assert.equal(manager.startDownload(mirror).started, false);
  assert.equal(await manager.waitReady(), true);
  const pinned = await manager.pinVersion();
  assert.match(pinned.id, /^[0-9a-f]{64}$/);
  assert.equal(manager.status().assetId, pinned.id);
  assert.equal(manager.status().ready, true);
  assert.equal((await readdir(join(dir, 'local-asr'))).some((name) => name.startsWith('.staging-')), false);
  assert.equal(await pinned.transcribeWavBytes(Buffer.from('wav fixture')), '本机转写');
  assert.deepEqual(calls.slice(0, 3).map((call) => call.cmd), [tarPath, tarPath, tarPath]);
  assert.ok(calls.slice(0, 3).every((call) => call.opts.shell === false));
  const infer = calls.at(-1);
  assert.ok(infer.cmd.includes(pinned.id));
  assert.ok(infer.opts.cwd.includes('中文'));
  assert.ok(infer.args.every((arg) => /^[\x20-\x7e]+$/.test(arg) && !win32.isAbsolute(arg)));
});

test('rejects wrong digest/header/overrun/HTML before tar', async (t) => {
  const cases = [
    ['http', () => response('<html>portal</html>', { 'content-type': 'text/html' })],
    ['http', () => new Response('down', { status: 500 })],
    ['integrity', () => response(Buffer.alloc(model.length, 7))],
    ['integrity', () => response(model, { 'content-length': String(model.length + 1) })],
    ['integrity', () => response(Buffer.concat([model, Buffer.from('X')]))],
    ['integrity', () => response(Buffer.alloc(0))],
    ['integrity', (url) => response(url.endsWith('/model.int8.onnx') ? model : url.endsWith('/tokens.txt') ? tokens : Buffer.alloc(alpha.archive.length, 7))],
  ];
  for (const [reason, fetchFn] of cases) {
    const { manager, calls } = await setup(t, { fetchFn });
    manager.startDownload(mirror);
    await assert.rejects(() => manager.waitReady(), new RegExp(`failed/${reason}`));
    assert.equal(manager.status().ready, false);
    assert.deepEqual(calls, []);
  }
});

test('untrusted archive is rejected before even listing; trusted archive listings must obey expansion and path limits', async (t) => {
  const listings = [
    ['../escape', '-rw-r--r-- 0 u g 32 Jan 15 2026 ../escape'],
    ['a:stream', '-rw-r--r-- 0 u g 32 Jan 15 2026 a:stream'],
    ['CON.exe', '-rw-r--r-- 0 u g 32 Jan 15 2026 CON.exe'],
    ['x', 'lrwxrwxrwx 0 u g 0 Jan 15 2026 x -> y'],
    ['x', '-rw-r--r-- 0 u g 0 Jan 15 2026 x link to y'],
    ['x', '-rw-r--r-- 0 u g 9000000000 Jan 15 2026 x'],
  ];
  const { dir, calls, manager } = await setup(t);
  const fake = join(dir, 'unknown.tar.bz2');
  await writeFile(fake, Buffer.alloc(alpha.archive.length, 5));
  manager.startDownload({ localPath: fake });
  await assert.rejects(() => manager.waitReady(), /failed\/integrity/);
  assert.deepEqual(calls, []);
  for (const [name, verbose] of listings) {
    const target = alpha.asset.archive.member;
    const { manager, calls } = await setup(t, { tar: async (_cmd, [flag]) => ({ stdout: flag === '-tf'
      ? `${name}\n${target}\n`
      : `${verbose}\n-rwxr-xr-x 0 u g ${alpha.exe.length} Jan 15 2026 ${target}\n` }) });
    manager.startDownload(mirror);
    await assert.rejects(() => manager.waitReady(), /failed\/integrity/);
    assert.ok(calls.length > 0);
    assert.ok(calls.every((call) => call.args[0] !== '-xf'));
  }
});

test('import validates executable SHA and x64 PE independently; execution vs storage diagnostics do not include raw process output', async (t) => {
  const arm = fixture('arm', pe(0xaa64));
  const { dir, manager } = await setup(t, { assets: [alpha.asset, arm.asset], infer: async () => {
    throw Object.assign(new Error('private absolute path and transcript'), { code: 'EACCES' });
  } });
  const source = join(dir, '中文 import');
  await files(source, arm.exe);
  manager.startDownload({ localPath: `"${source}"` });
  await assert.rejects(() => manager.waitReady(), /failed\/integrity/);
  await files(source, Buffer.alloc(alpha.exe.length, 1));
  manager.startDownload({ localPath: source });
  await assert.rejects(() => manager.waitReady(), /failed\/integrity/);
  await files(source, alpha.exe);
  manager.startDownload({ localPath: source });
  await manager.waitReady();
  const pinned = await manager.pinVersion();
  await assert.rejects(() => pinned.transcribeWavBytes(Buffer.from('wav')), (err) => err.reason === 'execution' && !err.message.includes('private'));
  await mkdir(join(dir, 'bad-storage'));
  await writeFile(join(dir, 'bad-storage', 'local-asr'), 'not a directory');
  const badStorage = createLocalAsrManager({ root: join(dir, 'bad-storage'), platform: 'win32', arch: 'x64' });
  badStorage.startDownload({ localPath: source });
  await assert.rejects(() => badStorage.waitReady(), /failed\/storage/);
});

test('a cancelled job drains before an immediate retry, old ready and failed phase are independent, and pins survive restart', async (t) => {
  let finishFirst;
  let notifyFirst;
  const firstFetch = new Promise((resolve) => { notifyFirst = resolve; });
  const { dir, manager, reload, fetches } = await setup(t, { fetchFn: async () => {
    notifyFirst();
    return new Promise((resolve) => { finishFirst = () => resolve(response(model)); });
  } });
  const srcA = join(dir, 'A');
  const srcB = join(dir, 'B');
  await files(srcA, alpha.exe);
  await files(srcB, beta.exe);
  manager.startDownload({ localPath: srcA });
  await manager.waitReady();
  const a = await manager.pinVersion();
  manager.startDownload(mirror);
  await firstFetch;
  assert.equal(manager.status().ready, true);
  assert.equal(manager.cancelDownload().phase, 'cancelled');
  assert.equal(manager.startDownload({ localPath: srcB }).started, true);
  assert.equal(manager.startDownload({ localPath: srcA }).started, false);
  finishFirst();
  assert.equal((await terminal(manager, ['ready', 'failed'])).phase, 'ready');
  assert.equal(fetches.length, 1);
  const b = await manager.pinVersion();
  assert.notEqual(a.id, b.id);
  assert.equal(await a.transcribeWavBytes(Buffer.from('wav')), '本机转写');
  assert.equal(await reload().waitReady(undefined, a.id), true);
  assert.equal((await reload().pinVersion()).id, b.id);
  await assert.rejects(() => reload().pinVersion('0'.repeat(64)), /资产|版本/);
  await assert.rejects(() => reload().waitReady(undefined, '0'.repeat(64)), /资产|版本/);
  manager.startDownload({ localPath: 'invalid' });
  assert.equal((await terminal(manager)).phase, 'failed');
  assert.equal(await manager.isReady(), true);
  assert.equal(await manager.waitReady(), true);
  assert.equal(manager.status().phase, 'failed');
  assert.equal(manager.status().reason, 'integrity');
  assert.ok(manager.status().errorMessage);
  assert.equal((await manager.pinVersion()).id, b.id);
  await writeFile(join(dir, 'local-asr', 'versions', a.id, 'sherpa-onnx-offline.exe'), Buffer.alloc(alpha.exe.length));
  await assert.rejects(() => a.transcribeWavBytes(Buffer.from('wav')), { reason: 'integrity' });
  assert.equal((await reload().pinVersion()).id, b.id);
});

test('legacy ready is migrated only after full validation and stays on disk', async (t) => {
  const { dir, reload } = await setup(t);
  const legacy = join(dir, 'local-asr', 'ready');
  await files(legacy, Buffer.alloc(alpha.exe.length));
  assert.equal(await reload().isReady(), false);
  await files(legacy, alpha.exe);
  const fresh = reload();
  assert.equal(await fresh.isReady(), true);
  const version = await fresh.pinVersion();
  assert.deepEqual(await readFile(join(legacy, 'sherpa-onnx-offline.exe')), alpha.exe);
  assert.equal((await reload().pinVersion()).id, version.id);
});

test('cancel followed by immediate retry reports preparing and damaged version directory is quarantined and repaired', async (t) => {
  const { dir, manager, reload } = await setup(t);
  const importDir = join(dir, 'import-repair');
  await files(importDir, alpha.exe);
  manager.startDownload({ localPath: importDir });
  assert.equal((await terminal(manager)).phase, 'ready');
  const id = manager.status().assetId;
  // Corrupt the published executable on disk; re-importing must quarantine and repair it.
  await writeFile(join(dir, 'local-asr', 'versions', id, 'sherpa-onnx-offline.exe'), Buffer.alloc(alpha.exe.length));
  const repaired = reload();
  repaired.startDownload({ localPath: importDir });
  assert.equal((await terminal(repaired)).phase, 'ready');
  assert.equal((await repaired.pinVersion()).id, id);

  // Cancel + immediate retry while draining must transition out of cancelled into preparing.
  const slow = createLocalAsrManager({
    root: join(dir, 'slow-root'),
    platform: 'win32',
    arch: 'x64',
    systemRoot: 'C:\\Windows',
    assets: [alpha.asset],
    fetchFn: async (_url, { signal }) => new Promise((_res, rej) => {
      signal.addEventListener('abort', () => setTimeout(() => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), 30), { once: true });
    }),
  });
  slow.startDownload({});
  slow.cancelDownload();
  const retrySnap = slow.startDownload({ localPath: importDir });
  assert.equal(retrySnap.started, true);
  assert.equal(retrySnap.queued, true);
  assert.equal(retrySnap.phase, 'preparing');
  assert.equal((await terminal(slow)).phase, 'ready');
});
