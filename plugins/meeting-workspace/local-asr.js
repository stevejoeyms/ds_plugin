import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, statSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_MODELSCOPE_BASE =
  'https://modelscope.cn/models/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/master';
export const DEFAULT_CLI_ARCHIVE = 'sherpa-onnx-v1.10.30-win-x64-static.tar.bz2';
export const DEFAULT_CLI_URLS = Object.freeze([
  `https://ghfast.top/https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.10.30/${DEFAULT_CLI_ARCHIVE}`,
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.10.30/${DEFAULT_CLI_ARCHIVE}`,
]);
export const ESTIMATED_TOTAL_BYTES = 240 * 1024 * 1024;

const CTRL_RE = /[\x00-\x1f\x7f]/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isAllowedUrlObject(u) {
  if (!u || u.username || u.password || u.hash) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname);
}

export function validateMirrorUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500 || CTRL_RE.test(trimmed)) return null;
  let u;
  try { u = new URL(trimmed); } catch { return null; }
  if (!isAllowedUrlObject(u)) return null;
  return trimmed.replace(/\/+$/, '');
}

export function validateLocalPath(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500 || CTRL_RE.test(trimmed)) return null;
  if (trimmed.startsWith('\\\\.\\') || trimmed.startsWith('//./')) return null;
  if (!isAbsolute(trimmed)) return null;
  return resolve(trimmed);
}

function classifyDownloadError(err) {
  if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') return 'cancelled';
  if (err?.reason && ['http', 'network', 'timeout', 'integrity', 'storage'].includes(err.reason)) return err.reason;
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('timeout')) return 'timeout';
  if (msg.includes('http') || msg.includes('html') || msg.includes('status')) return 'http';
  if (msg.includes('enospc') || msg.includes('eacces') || msg.includes('eperm')) return 'storage';
  if (msg.includes('fetch') || msg.includes('econn') || msg.includes('enotfound')) return 'network';
  return 'unknown';
}

function taggedError(message, reason) {
  const err = new Error(message);
  err.reason = reason;
  return err;
}

async function renameRetry(from, to) {
  for (let i = 0; i < 6; i++) {
    try { await rename(from, to); return; }
    catch (err) {
      if ((err.code !== 'EBUSY' && err.code !== 'EPERM') || i === 5) throw err;
      await new Promise((r) => setTimeout(r, 40 * (i + 1)));
    }
  }
}

async function findAssetFiles(dir, found = {}, depth = 0) {
  if (depth > 4) return found;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) throw taggedError('压缩包包含不支持的符号链接。', 'integrity');
    if (info.isDirectory()) {
      await findAssetFiles(full, found, depth + 1);
    } else if (info.isFile()) {
      if (entry.name === 'model.int8.onnx' && !found.model) found.model = full;
      else if (entry.name === 'tokens.txt' && !found.tokens) found.tokens = full;
      else if (entry.name === 'sherpa-onnx-offline.exe' && !found.exe) found.exe = full;
    }
  }
  return found;
}

export function parseSherpaOutput(stdout, stderr = '') {
  const extractJson = (raw) => {
    const out = [];
    for (const line of String(raw || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      if (line.startsWith('{') && line.endsWith('}')) {
        try {
          const parsed = JSON.parse(line);
          if (typeof parsed.text === 'string' && parsed.text.trim()) out.push(parsed.text.trim());
        } catch {}
      }
    }
    return out;
  };
  const jsonOut = extractJson(stdout);
  if (jsonOut.length) return jsonOut.join(' ').trim();
  const jsonErr = extractJson(stderr);
  if (jsonErr.length) return jsonErr.join(' ').trim();

  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const texts = [];
  for (const line of lines) {
    if (/^(Creating recognizer|Elapsed|Wave filename|Num threads|Started|Done|Real time factor|Audio duration|recognizer created|OfflineRecognizerConfig|parse-options\.cc|decoding method|----+)/i.test(line)) continue;
    texts.push(line);
  }
  return texts.join(' ').trim();
}

export function createLocalAsrManager({
  root,
  signal: lifeSignal,
  fetchFn = globalThis.fetch,
  execFileFn = execFileAsync,
  platform = process.platform,
} = {}) {
  const supported = platform === 'win32';
  const baseDir = root ? join(root, 'local-asr') : null;
  const readyDir = baseDir ? join(baseDir, 'ready') : null;

  let activeJob = null;
  let activeInferenceCount = 0;
  const listeners = new Set();
  const state = {
    phase: supported ? 'unprepared' : 'unavailable',
    supported,
    source: supported ? 'plugin' : 'host',
    downloadedBytes: 0,
    totalBytes: 0,
    percent: undefined,
    step: undefined,
    reason: undefined,
    errorMessage: undefined,
  };

  function emit() {
    const snap = status();
    for (const fn of [...listeners]) {
      try { fn(snap); } catch {}
    }
  }

  function checkReadySync() {
    if (!supported || !readyDir || activeJob) return false;
    try {
      const m = statSync(join(readyDir, 'model.int8.onnx'));
      const t = statSync(join(readyDir, 'tokens.txt'));
      const e = statSync(join(readyDir, 'sherpa-onnx-offline.exe'));
      if (m.isFile() && m.size > 0 && t.isFile() && t.size > 0 && e.isFile() && e.size > 0) {
        state.phase = 'ready';
        state.percent = 100;
        state.reason = undefined;
        state.step = undefined;
        return true;
      }
    } catch {}
    if (state.phase === 'ready') {
      state.phase = 'unprepared';
      state.percent = undefined;
      state.downloadedBytes = 0;
      state.totalBytes = 0;
    }
    return false;
  }

  function status() {
    checkReadySync();
    return {
      phase: state.phase,
      supported: state.supported,
      source: state.source,
      ...(Number.isFinite(state.percent) ? { percent: state.percent } : {}),
      ...(state.downloadedBytes > 0 ? { downloadedBytes: state.downloadedBytes } : {}),
      ...(state.totalBytes > 0 ? { totalBytes: state.totalBytes } : {}),
      ...(state.step ? { step: state.step } : {}),
      ...(state.reason ? { reason: state.reason } : {}),
    };
  }

  async function checkReadyOnDisk() {
    if (!supported || !readyDir) return false;
    try {
      const [m, t, e] = await Promise.all([
        stat(join(readyDir, 'model.int8.onnx')),
        stat(join(readyDir, 'tokens.txt')),
        stat(join(readyDir, 'sherpa-onnx-offline.exe')),
      ]);
      if (m.isFile() && m.size > 0 && t.isFile() && t.size > 0 && e.isFile() && e.size > 0) {
        if (!activeJob && state.phase !== 'ready') {
          state.phase = 'ready';
          state.percent = 100;
          state.reason = undefined;
          state.step = undefined;
          emit();
        }
        return true;
      }
    } catch {}
    if (!activeJob && state.phase === 'ready') {
      state.phase = 'unprepared';
      state.percent = undefined;
      state.downloadedBytes = 0;
      state.totalBytes = 0;
      emit();
    }
    return false;
  }

  async function cleanupOrphanStaging() {
    if (!baseDir) return;
    try {
      const entries = await readdir(baseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith('.staging-')) {
          await rm(join(baseDir, entry.name), { recursive: true, force: true }).catch(() => {});
        }
      }
    } catch {}
  }

  if (lifeSignal) {
    lifeSignal.addEventListener('abort', () => {
      if (activeJob) {
        try { activeJob.controller.abort(); } catch {}
      }
    }, { once: true });
  }

  async function downloadFile(url, destFile, jobSignal, onChunk) {
    if (jobSignal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const idleController = new AbortController();
    let idle = setTimeout(() => idleController.abort(taggedError('下载空闲超时。', 'timeout')), 30000);
    const resetIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => idleController.abort(taggedError('下载空闲超时。', 'timeout')), 30000);
    };
    const combinedSignal = AbortSignal.any([jobSignal, idleController.signal]);
    const partPath = destFile + '.part';
    try {
      const res = await fetchFn(url, {
        signal: combinedSignal,
        redirect: 'follow',
        headers: { 'accept-encoding': 'identity' },
      });
      if (res.url) {
        let finalUrl;
        try { finalUrl = new URL(res.url); } catch { finalUrl = null; }
        if (!isAllowedUrlObject(finalUrl)) { await res.body?.cancel?.().catch(() => {}); throw taggedError('重定向到不受信任的地址。', 'http'); }
      }
      if (!res.ok) { await res.body?.cancel?.().catch(() => {}); throw taggedError(`HTTP ${res.status}`, 'http'); }
      const ctype = String(res.headers?.get?.('content-type') || '').toLowerCase();
      if (ctype.includes('text/html')) { await res.body?.cancel?.().catch(() => {}); throw taggedError('下载地址返回了网页而非模型文件。', 'http'); }
      const contentEncoding = String(res.headers?.get?.('content-encoding') || '').trim().toLowerCase();
      const compressed = Boolean(contentEncoding && contentEncoding !== 'identity');
      const rawLen = res.headers?.get?.('content-length');
      const expected = rawLen == null ? null : Number(rawLen);
      if (expected === 0) { await res.body?.cancel?.().catch(() => {}); throw taggedError('响应内容为空（0 字节）。', 'integrity'); }
      const body = res.body;
      if (!body) throw taggedError('响应体为空。', 'http');

      let written = 0;
      const readable = typeof body.getReader === 'function' ? Readable.fromWeb(body) : body;
      const out = createWriteStream(partPath, { mode: 0o600 });
      const meter = new Transform({
        transform(chunk, _enc, cb) {
          resetIdle();
          written += chunk.length;
          onChunk(chunk.length, Number.isFinite(expected) && expected > 0 ? expected : 0);
          cb(null, chunk);
        },
      });
      await pipeline(readable, meter, out, { signal: combinedSignal });
      if (written === 0) throw taggedError('下载文件为空（0 字节）。', 'integrity');
      if (!compressed && Number.isFinite(expected) && expected > 0 && written !== expected) {
        throw taggedError('下载文件大小与响应头不一致。', 'integrity');
      }
      await renameRetry(partPath, destFile);
    } catch (err) {
      await rm(partPath, { force: true }).catch(() => {});
      if (idleController.signal.aborted && !jobSignal.aborted) {
        throw idleController.signal.reason || taggedError('下载空闲超时。', 'timeout');
      }
      throw err;
    } finally {
      clearTimeout(idle);
    }
  }

  async function safeExtractArchive(archivePath, extractDir, jobSignal) {
    const resolved = resolve(archivePath);
    const tarExe = platform === 'win32' ? 'tar.exe' : 'tar';
    const execOpts = { signal: jobSignal, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024 };
    const [{ stdout: listOut }, { stdout: verbOut }] = await Promise.all([
      execFileFn(tarExe, ['-tf', resolved], execOpts),
      execFileFn(tarExe, ['-tvf', resolved], execOpts),
    ]);
    const members = String(listOut || '').split(/\r?\n/).map((s) => s.replace(/\r$/, '')).filter(Boolean);
    const verbLines = String(verbOut || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!members.length || !verbLines.length) throw taggedError('压缩包内容为空。', 'integrity');
    for (const line of verbLines) {
      if (!/^[-d]/i.test(line) || /\s->\s|\slink to\s/i.test(line)) {
        throw taggedError('压缩包包含不支持的符号链接或特殊条目。', 'integrity');
      }
    }
    for (const member of members) {
      const parts = member.split(/[\\/]/);
      if (member.startsWith('/') || member.startsWith('\\') || /^[A-Za-z]:/.test(member) || parts.includes('..')) {
        throw taggedError('压缩包包含非法路径。', 'integrity');
      }
    }
    await mkdir(extractDir, { recursive: true });
    await execFileFn(tarExe, ['-xf', resolved, '-C', extractDir], {
      signal: jobSignal,
      shell: false,
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 4 * 1024 * 1024,
    });
  }

  async function promoteFromDir(found, jobSignal) {
    if (!found.model || !found.tokens || !found.exe) {
      throw taggedError('缺少必要模型或运行文件（model.int8.onnx / tokens.txt / sherpa-onnx-offline.exe）。', 'integrity');
    }
    for (const p of [found.model, found.tokens, found.exe]) {
      const info = await stat(p);
      if (!info.isFile() || info.size <= 0) {
        throw taggedError('模型或运行文件为空，校验失败。', 'integrity');
      }
    }
    jobSignal?.throwIfAborted?.();
    if (activeInferenceCount > 0) {
      throw taggedError('正在执行本机转写，请稍后再更新模型。', 'storage');
    }
    const stagingPromote = join(baseDir, '.staging-promote-' + randomUUID());
    const backup = join(baseDir, '.ready-bak-' + randomUUID());
    let hadReady = false;
    try {
      await mkdir(stagingPromote, { recursive: true });
      await copyFile(found.model, join(stagingPromote, 'model.int8.onnx'));
      await copyFile(found.tokens, join(stagingPromote, 'tokens.txt'));
      await copyFile(found.exe, join(stagingPromote, 'sherpa-onnx-offline.exe'));
      jobSignal?.throwIfAborted?.();
      if (activeInferenceCount > 0) {
        throw taggedError('正在执行本机转写，请稍后再更新模型。', 'storage');
      }
      try {
        await stat(readyDir);
        await renameRetry(readyDir, backup);
        hadReady = true;
      } catch {}
      try {
        await renameRetry(stagingPromote, readyDir);
        if (hadReady) await rm(backup, { recursive: true, force: true }).catch(() => {});
      } catch (err) {
        if (hadReady) await renameRetry(backup, readyDir).catch(() => {});
        throw err;
      }
    } finally {
      await rm(stagingPromote, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function runDownloadOrImport(options = {}) {
    const controller = new AbortController();
    const jobSignal = lifeSignal ? AbortSignal.any([lifeSignal, controller.signal]) : controller.signal;
    const stagingDir = join(baseDir, '.staging-' + randomUUID());
    activeJob = { controller };
    state.phase = 'downloading';
    state.downloadedBytes = 0;
    state.totalBytes = ESTIMATED_TOTAL_BYTES;
    state.percent = 0;
    state.reason = undefined;
    state.step = 'download';
    emit();

    try {
      await cleanupOrphanStaging();
      await mkdir(stagingDir, { recursive: true });
      const localPathRaw = options.localPath;
      if (localPathRaw) {
        const cleanLocal = validateLocalPath(localPathRaw);
        if (!cleanLocal) throw taggedError('本地模型路径无效（须为绝对路径且不含非法字符）。', 'integrity');
        const info = await lstat(cleanLocal);
        state.phase = 'extracting';
        state.step = 'extract';
        state.percent = 60;
        emit();
        if (info.isDirectory()) {
          const found = await findAssetFiles(cleanLocal);
          await promoteFromDir(found, jobSignal);
        } else if (info.isFile()) {
          const extractDir = join(stagingDir, 'extracted');
          await safeExtractArchive(cleanLocal, extractDir, jobSignal);
          const found = await findAssetFiles(extractDir);
          await promoteFromDir(found, jobSignal);
        } else {
          throw taggedError('本地路径既不是文件也不是目录。', 'integrity');
        }
      } else {
        const customMirror = options.mirrorUrl ? validateMirrorUrl(options.mirrorUrl) : null;
        if (options.mirrorUrl && !customMirror) {
          throw taggedError('镜像地址无效：仅支持 https://（或本机回环 http://）。', 'http');
        }
        const modelBase = customMirror || DEFAULT_MODELSCOPE_BASE;
        const modelOut = join(stagingDir, 'model.int8.onnx');
        const tokensOut = join(stagingDir, 'tokens.txt');
        const cliArchiveOut = join(stagingDir, DEFAULT_CLI_ARCHIVE);
        let received = 0;
        const trackProgress = (delta) => {
          received += delta;
          state.downloadedBytes = received;
          state.totalBytes = Math.max(ESTIMATED_TOTAL_BYTES, received);
          state.percent = Math.min(92, Math.round((received / state.totalBytes) * 92));
          emit();
        };

        await downloadFile(`${modelBase}/model.int8.onnx`, modelOut, jobSignal, trackProgress);
        await downloadFile(`${modelBase}/tokens.txt`, tokensOut, jobSignal, trackProgress);

        const cliCandidates = customMirror ? [`${customMirror}/${DEFAULT_CLI_ARCHIVE}`] : DEFAULT_CLI_URLS;
        let cliDownloaded = false;
        let lastCliErr = null;
        for (const cliUrl of cliCandidates) {
          try {
            await downloadFile(cliUrl, cliArchiveOut, jobSignal, trackProgress);
            cliDownloaded = true;
            break;
          } catch (err) {
            lastCliErr = err;
            if (jobSignal.aborted) throw err;
          }
        }
        if (!cliDownloaded) throw lastCliErr || taggedError('运行库下载失败。', 'network');

        state.phase = 'extracting';
        state.step = 'extract';
        state.percent = 95;
        emit();
        const extractDir = join(stagingDir, 'cli');
        await safeExtractArchive(cliArchiveOut, extractDir, jobSignal);
        const foundCli = await findAssetFiles(extractDir);
        await promoteFromDir({ model: modelOut, tokens: tokensOut, exe: foundCli.exe }, jobSignal);
      }

      await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      state.phase = 'ready';
      state.percent = 100;
      state.step = undefined;
      state.reason = undefined;
      emit();
    } catch (err) {
      const reason = classifyDownloadError(err);
      if (reason === 'cancelled' || controller.signal.aborted) {
        state.phase = 'cancelled';
        state.reason = undefined;
      } else {
        state.phase = 'failed';
        state.reason = reason;
      }
      state.step = undefined;
      emit();
    } finally {
      activeJob = null;
      await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return {
    get supported() { return supported; },
    status,
    async isReady() {
      return await checkReadyOnDisk();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    startDownload(options = {}) {
      if (!supported) {
        throw Error('当前平台暂不支持插件自动下载本机模型（仅支持 Windows x64）。');
      }
      if (!baseDir) throw Error('未配置插件数据目录，无法下载本机模型。');
      if (activeJob) {
        return { ...status(), started: false };
      }
      void runDownloadOrImport(options);
      return { ...status(), started: true };
    },
    cancelDownload() {
      if (activeJob) {
        try { activeJob.controller.abort(); } catch {}
        state.phase = 'cancelled';
        state.step = undefined;
        state.reason = undefined;
        emit();
        return { ...status(), cancelled: true };
      }
      return { ...status(), cancelled: false };
    },
    async waitReady(signal) {
      if (await checkReadyOnDisk()) return true;
      if (!['downloading', 'extracting'].includes(state.phase)) {
        throw Error('本机 SenseVoice 未就绪（' + state.phase + (state.reason ? '/' + state.reason : '') + '）。请先下载本机转写模型。');
      }
      return await new Promise((resolveWait, rejectWait) => {
        const onAbort = () => { cleanup(); rejectWait(Object.assign(new Error('Aborted'), { name: 'AbortError' })); };
        const unsub = this.subscribe((snap) => {
          if (snap.phase === 'ready') { cleanup(); resolveWait(true); }
          else if (['failed', 'cancelled', 'unavailable'].includes(snap.phase)) {
            cleanup();
            rejectWait(Error('本机 SenseVoice 未就绪（' + snap.phase + (snap.reason ? '/' + snap.reason : '') + '）。请先下载本机转写模型。'));
          }
        });
        const cleanup = () => {
          unsub();
          signal?.removeEventListener('abort', onAbort);
        };
        if (signal?.aborted) return onAbort();
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    async transcribeWaveBuffer(wavBuffer, signal) {
      let wavPath = null;
      activeInferenceCount++;
      try {
        if (!(await checkReadyOnDisk())) {
          throw Error('本机 SenseVoice 未就绪，请先下载本机转写模型。');
        }
        await mkdir(baseDir, { recursive: true });
        wavPath = join(baseDir, `chunk-${randomUUID()}.wav`);
        await writeFile(wavPath, wavBuffer, { mode: 0o600 });
        const { stdout, stderr } = await execFileFn(join(readyDir, 'sherpa-onnx-offline.exe'), [
          `--sense-voice-model=${join(readyDir, 'model.int8.onnx')}`,
          `--tokens=${join(readyDir, 'tokens.txt')}`,
          '--sense-voice-use-itn=1',
          '--num-threads=4',
          wavPath,
        ], {
          signal,
          shell: false,
          windowsHide: true,
          timeout: 60000,
          maxBuffer: 4 * 1024 * 1024,
        });
        return parseSherpaOutput(stdout, stderr);
      } finally {
        activeInferenceCount = Math.max(0, activeInferenceCount - 1);
        if (wavPath) await rm(wavPath, { force: true }).catch(() => {});
      }
    },
  };
}
