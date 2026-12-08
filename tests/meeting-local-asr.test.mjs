import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createLocalAsrManager,
  parseSherpaOutput,
  validateLocalPath,
  validateMirrorUrl,
} from '../plugins/meeting-workspace/local-asr.js';
import { getLocalSpeechStatus, prepareLocalSpeech, cancelLocalSpeech, transcribeTracks } from '../plugins/meeting-workspace/host-engine.js';

function makeWav(seconds = 1) {
  const samples = 16000 * seconds;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  return buf;
}

function streamResponse(bodyBytes, { status = 200, contentType = 'application/octet-stream', contentLength, contentEncoding, url } = {}) {
  const buf = typeof bodyBytes === 'string' ? Buffer.from(bodyBytes) : bodyBytes;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(buf);
      controller.close();
    },
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: {
      get(k) {
        const lower = String(k).toLowerCase();
        if (lower === 'content-type') return contentType;
        if (lower === 'content-length') return contentLength ?? String(buf.length);
        if (lower === 'content-encoding') return contentEncoding ?? null;
        return null;
      },
    },
    body,
  };
}

test('validateMirrorUrl, validateLocalPath, and parseSherpaOutput enforce safety invariants', () => {
  assert.equal(validateMirrorUrl('https://modelscope.cn/models/test/'), 'https://modelscope.cn/models/test');
  assert.equal(validateMirrorUrl('http://127.0.0.1:8080/mirror'), 'http://127.0.0.1:8080/mirror');
  assert.equal(validateMirrorUrl('http://remote.example.com/mirror'), null);
  assert.equal(validateMirrorUrl('file:///etc/passwd'), null);
  assert.equal(validateMirrorUrl('https://user:pass@example.com/a'), null);
  assert.equal(validateMirrorUrl('https://example.com/a#frag'), null);

  assert.equal(validateLocalPath('relative/path'), null);
  assert.equal(validateLocalPath('\\\\.\\PhysicalDrive0'), null);
  assert.equal(validateLocalPath('/tmp/bad\x00path'), null);
  assert.ok(validateLocalPath('/tmp/sensevoice-local'));

  assert.equal(parseSherpaOutput('Creating recognizer...\n{"text":"你好 world"}\nDone'), '你好 world');
  assert.equal(parseSherpaOutput('', 'OfflineRecognizerConfig(feat=...)\nchunk-1.wav\n{"text":"来自 stderr 的识别结果"}\nElapsed seconds: 0.1'), '来自 stderr 的识别结果');
  assert.equal(parseSherpaOutput('会议纪要对齐测试'), '会议纪要对齐测试');
});

test('non-Windows host without speechToText stays unavailable and rejects download', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mw-local-asr-mac-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mgr = createLocalAsrManager({ root: dir, platform: 'darwin' });
  assert.equal(mgr.supported, false);
  assert.equal(getLocalSpeechStatus({}, mgr).phase, 'unavailable');
  assert.throws(() => prepareLocalSpeech({}, {}, mgr), /宿主未启用/);
});

test('Windows local-asr downloads from mirror, extracts safely, transcribes via transcribeTracks without allowAudioUpload', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mw-local-asr-win-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const fetchFn = async (url) => {
    if (url.endsWith('/model.int8.onnx')) return streamResponse('ONNX-MODEL-1', { url });
    if (url.endsWith('/tokens.txt')) return streamResponse('tokens-decompressed', { contentType: 'text/plain', contentEncoding: 'gzip', contentLength: '5', url });
    if (url.endsWith('.tar.bz2')) return streamResponse('FAKE-TAR', { contentType: 'application/x-bzip2', url });
    return streamResponse('not found', { status: 404, url });
  };

  const execCalls = [];
  const execFileFn = async (cmd, args) => {
    execCalls.push({ cmd, args });
    if (cmd === 'tar.exe' && args[0] === '-tf') {
      return { stdout: 'sherpa-onnx/bin/sherpa-onnx-offline.exe\n', stderr: '' };
    }
    if (cmd === 'tar.exe' && args[0] === '-tvf') {
      return { stdout: '-rw-r--r-- 0 0 10 sherpa-onnx/bin/sherpa-onnx-offline.exe\n', stderr: '' };
    }
    if (cmd === 'tar.exe' && args[0] === '-xf') {
      const dest = args[args.indexOf('-C') + 1];
      await mkdir(join(dest, 'sherpa-onnx', 'bin'), { recursive: true });
      await writeFile(join(dest, 'sherpa-onnx', 'bin', 'sherpa-onnx-offline.exe'), 'MZ-FAKE-EXE');
      return { stdout: '', stderr: '' };
    }
    if (cmd.endsWith('sherpa-onnx-offline.exe')) {
      return { stdout: '', stderr: 'OfflineRecognizerConfig(...)\n{"text":"确认 Windows 本机转写已打通。"}\nElapsed seconds: 0.12\n' };
    }
    throw new Error('Unexpected exec: ' + cmd);
  };

  const mgr = createLocalAsrManager({ root: dir, platform: 'win32', fetchFn, execFileFn });
  const started = prepareLocalSpeech({}, { mirrorUrl: 'https://mirror.example.com/asr' }, mgr);
  assert.equal(started.started, true);
  // Second concurrent trigger is ignored (single-flight)
  assert.equal(prepareLocalSpeech({}, { mirrorUrl: 'https://mirror.example.com/asr' }, mgr).started, false);

  await mgr.waitReady();
  assert.equal(getLocalSpeechStatus({}, mgr).phase, 'ready');
  // No leftover .staging-* dirs
  const entries = await readdir(join(dir, 'local-asr'));
  assert.equal(entries.some((n) => n.startsWith('.staging-')), false);

  // Run real transcribeTracks pipeline with allowAudioUpload: false
  const wavPath = join(dir, 'meeting.wav');
  await writeFile(wavPath, makeWav(1));
  const checkpoints = [];
  const transcript = await transcribeTracks({}, {
    tracks: [{ id: 'mic', path: wavPath }],
    settings: { asrProvider: 'sensevoice-local', allowAudioUpload: false, mixTracks: false },
    checkpoint: {},
    saveCheckpoint: async (cp) => { checkpoints.push(cp); },
    localAsr: mgr,
  });
  assert.match(transcript, /\[00:00\] 确认 Windows 本机转写已打通。/);
  assert.equal(checkpoints.length, 1);
  assert.ok(execCalls.some((c) => c.cmd.endsWith('sherpa-onnx-offline.exe')));
});

test('local-asr rejects HTML/zip-slip/cancel cleanly without leaving partial ready state', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mw-local-asr-err-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // 1) HTML captive portal response -> failed(http)
  const mgr1 = createLocalAsrManager({
    root: dir,
    platform: 'win32',
    fetchFn: async (url) => streamResponse('<html>login</html>', { contentType: 'text/html; charset=utf-8', url }),
  });
  mgr1.startDownload({ mirrorUrl: 'https://mirror.example.com/asr' });
  await assert.rejects(() => mgr1.waitReady(), /failed\/http/);
  assert.equal(await mgr1.isReady(), false);

  // 1b) HTTP 500 & Content-Length truncation -> failed(http) / failed(integrity)
  const mgr500 = createLocalAsrManager({
    root: dir,
    platform: 'win32',
    fetchFn: async (url) => streamResponse('err', { status: 500, url }),
  });
  mgr500.startDownload({ mirrorUrl: 'https://mirror.example.com/asr' });
  await assert.rejects(() => mgr500.waitReady(), /failed\/http/);

  const mgrTrunc = createLocalAsrManager({
    root: dir,
    platform: 'win32',
    fetchFn: async (url) => streamResponse('SHORT', { contentLength: '999', url }),
  });
  mgrTrunc.startDownload({ mirrorUrl: 'https://mirror.example.com/asr' });
  await assert.rejects(() => mgrTrunc.waitReady(), /failed\/integrity/);

  // 1c) Zero-byte response -> failed(integrity)
  const mgrZero = createLocalAsrManager({
    root: dir,
    platform: 'win32',
    fetchFn: async (url) => streamResponse(Buffer.alloc(0), { url }),
  });
  mgrZero.startDownload({ mirrorUrl: 'https://mirror.example.com/asr' });
  await assert.rejects(() => mgrZero.waitReady(), /failed\/integrity/);

  // 2) Zip-slip with spaces / symlink entry in archive (-tf + -tvf) -> failed(integrity)
  const zipSlipArc = join(dir, 'bad.tar.bz2');
  await writeFile(zipSlipArc, 'BAD');
  const mgr2 = createLocalAsrManager({
    root: dir,
    platform: 'win32',
    execFileFn: async (_cmd, args) => ({
      stdout: args[0] === '-tf'
        ? '../evil dir/evil.exe\n'
        : '-rw-r--r-- 0 0 10 ../evil dir/evil.exe\n',
      stderr: '',
    }),
  });
  mgr2.startDownload({ localPath: zipSlipArc });
  await assert.rejects(() => mgr2.waitReady(), /failed\/integrity/);

  const mgrSym = createLocalAsrManager({
    root: dir,
    platform: 'win32',
    execFileFn: async (_cmd, args) => ({
      stdout: args[0] === '-tf'
        ? 'evil\n'
        : 'lrwxr-xr-x 0 0 0 evil -> /etc/passwd\n',
      stderr: '',
    }),
  });
  mgrSym.startDownload({ localPath: zipSlipArc });
  await assert.rejects(() => mgrSym.waitReady(), /failed\/integrity/);

  // 3) Cancel mid-flight -> cancelled & no leftover .part / .staging-*
  const mgr3 = createLocalAsrManager({
    root: dir,
    platform: 'win32',
    fetchFn: async (_url, { signal }) => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-length' ? '10000' : 'application/octet-stream') },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from('PART1'));
          signal?.addEventListener('abort', () => {
            try { controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' })); } catch {}
          });
        },
      }),
    }),
  });
  mgr3.startDownload({ mirrorUrl: 'https://mirror.example.com/asr' });
  await new Promise((r) => setTimeout(r, 30));
  const cancelled = cancelLocalSpeech({}, mgr3);
  assert.equal(cancelled.phase, 'cancelled');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await mgr3.isReady(), false);
  const leftovers = await readdir(join(dir, 'local-asr')).catch(() => []);
  assert.equal(leftovers.some((n) => n.startsWith('.staging-') || n.endsWith('.part')), false);

  // 4) Local directory import -> ready
  const importDir = join(dir, 'offline-bundle');
  await mkdir(importDir, { recursive: true });
  await writeFile(join(importDir, 'model.int8.onnx'), 'M');
  await writeFile(join(importDir, 'tokens.txt'), 'T');
  await writeFile(join(importDir, 'sherpa-onnx-offline.exe'), 'MZ');
  mgr3.startDownload({ localPath: importDir });
  await mgr3.waitReady();
  assert.equal(mgr3.status().phase, 'ready');
  assert.equal(await mgr3.waitReady(), true);

  // 5) Deleting ready file demotes status & waitReady back to unprepared
  await rm(join(dir, 'local-asr', 'ready', 'model.int8.onnx'));
  assert.equal(mgr3.status().phase, 'unprepared');
  await assert.rejects(() => mgr3.waitReady(), /unprepared/);
});
