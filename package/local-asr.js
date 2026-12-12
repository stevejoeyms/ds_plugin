import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, open, opendir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { DEFAULT_MODELSCOPE_BASE, TRUSTED_ASR_ASSETS } from './asr-assets.js';

export { DEFAULT_MODELSCOPE_BASE };
export const DEFAULT_CLI_ARCHIVE = TRUSTED_ASR_ASSETS[0].archive.name;
export const DEFAULT_CLI_URLS = Object.freeze([TRUSTED_ASR_ASSETS[0].archive.url]);
export const ESTIMATED_TOTAL_BYTES = totalBytes(TRUSTED_ASR_ASSETS[0]);

const execFileAsync = promisify(execFile);
const NAMES = Object.freeze({ model: 'model.int8.onnx', tokens: 'tokens.txt', exe: 'sherpa-onnx-offline.exe' });
const FILE_KEYS = Object.keys(NAMES);
const CONTROL = /[\x00-\x1f\x7f]/;
const SHA256 = /^[0-9a-f]{64}$/;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const STORAGE_CODES = new Set(['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'EISDIR', 'ENOSPC', 'EDQUOT', 'EROFS', 'EBUSY', 'EMFILE', 'ENFILE', 'EIO', 'EEXIST', 'EXDEV', 'ENAMETOOLONG']);
const MAX_ENTRIES = 1024;
const MAX_EXPANDED_BYTES = 1536 * 1024 * 1024; // Official static archives include a large, unused onnxruntime.lib.
const MAX_TOOL_OUTPUT = 1024 * 1024;

function allowedUrl(u) {
  return u && !u.username && !u.password && !u.hash &&
    (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname)));
}

export function validateMirrorUrl(raw) {
  if (typeof raw !== 'string' || CONTROL.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  try {
    const url = new URL(trimmed);
    return allowedUrl(url) && !url.search ? url.href.replace(/\/+$/, '') : null;
  } catch { return null; }
}

export function validateLocalPath(raw) {
  if (typeof raw !== 'string' || CONTROL.test(raw) || raw.length > 504) return null;
  let path = raw.trim();
  if (path.startsWith('"') || path.startsWith("'")) {
    if (path.length < 2 || path.at(-1) !== path[0]) return null;
    path = path.slice(1, -1);
  }
  if (!path || path.length > 500 || path.includes('"') || /^[\\/]{2}[.?][\\/]/.test(path)) return null;
  if (!isAbsolute(path) || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(path))) return null;
  return resolve(path);
}

function error(reason, message) {
  return Object.assign(new Error(message), { reason });
}
const integrity = (msg = '文件大小、SHA-256 或架构与受信任清单不匹配。') => error('integrity', msg);
const storage = () => error('storage', '无法读写本机转写资产或临时文件。请检查磁盘空间与目录权限。');
const abortError = () => new DOMException('Aborted', 'AbortError');
const isAbort = (err) => err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
function checkAbort(signal) { if (signal?.aborted) throw abortError(); }
function combine(...signals) {
  const present = signals.filter(Boolean);
  return present.length > 1 ? AbortSignal.any(present) : present[0];
}

function withAbort(promise, signal) {
  if (!signal) return promise;
  checkAbort(signal);
  return new Promise((resolveWait, rejectWait) => {
    const onAbort = () => rejectWait(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolveWait, rejectWait).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function totalBytes(asset) { return asset.model.size + asset.tokens.size + (asset.exe.url ? asset.exe.size : asset.archive.size); }
function assetIdentity(asset) {
  return createHash('sha256').update(JSON.stringify(['windows-x64', ...FILE_KEYS.map((key) => [NAMES[key], asset[key].size, asset[key].sha256])])).digest('hex');
}
function verifiedManifest(specs) {
  const versions = new Map();
  for (const spec of specs) {
    const asset = structuredClone(spec);
    for (const key of [...FILE_KEYS, 'archive']) {
      const item = asset[key];
      if (!item || !SHA256.test(item.sha256) || !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > MAX_EXPANDED_BYTES) {
        throw Error('Invalid trusted ASR asset manifest');
      }
    }
    if (!/^[\w.-]+\.tar\.bz2$/.test(asset.archive.name) || !safeMember(asset.archive.member) || basename(asset.archive.member) !== NAMES.exe) {
      throw Error('Invalid trusted ASR archive member');
    }
    asset.id = assetIdentity(asset);
    versions.set(asset.id, asset);
  }
  if (!versions.size) throw Error('Empty trusted ASR asset manifest');
  return versions;
}

async function renameRetry(from, to, signal) {
  for (let i = 0; ; i++) {
    checkAbort(signal);
    try { await rename(from, to); return; }
    catch (err) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(err.code) || i === 5) throw err;
      await new Promise((r) => setTimeout(r, 40 * (i + 1)));
    }
  }
}

async function verifyFile(path, specs, signal, destination) {
  checkAbort(signal);
  const info = await lstat(path);
  const candidates = specs.filter(({ size }) => size === info.size);
  if (!info.isFile() || info.nlink !== 1 || !candidates.length) throw integrity();
  const hash = createHash('sha256');
  const input = createReadStream(path, { signal });
  const { meter, finish } = fileMeter(info.size, hash);
  if (destination) {
    await pipeline(input, meter, createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal });
  } else {
    // Drain the same bounded stream without creating a second on-disk copy.
    await pipeline(input, meter, async (source) => { for await (const _chunk of source) { /* already hashed */ } }, { signal });
  }
  const digest = finish();
  const match = candidates.find(({ sha256 }) => sha256 === digest);
  if (!match) throw integrity();
  return match;
}

function fileMeter(size, hash, onBytes = () => {}) {
  let bytes = 0;
  return {
    meter: new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > size) return callback(integrity('文件超过受信任清单的字节上限。'));
        hash.update(chunk);
        onBytes(chunk.length);
        callback(null, chunk);
      },
    }),
    finish() {
      if (bytes !== size) throw integrity('文件大小与受信任清单不匹配。');
      return hash.digest('hex');
    },
  };
}

async function verifyX64(path) {
  const file = await open(path, 'r');
  try {
    const dos = Buffer.alloc(64);
    if ((await file.read(dos, 0, dos.length, 0)).bytesRead !== dos.length || dos.readUInt16LE(0) !== 0x5a4d) throw integrity();
    const offset = dos.readUInt32LE(0x3c);
    const pe = Buffer.alloc(26);
    if (offset < 64 || (await file.read(pe, 0, pe.length, offset)).bytesRead !== pe.length ||
      pe.readUInt32LE(0) !== 0x4550 || pe.readUInt16LE(4) !== 0x8664 || pe.readUInt16LE(20) < 2 || pe.readUInt16LE(24) !== 0x20b ||
      (pe.readUInt16LE(22) & 0x2002) !== 0x0002) throw integrity('运行文件不是 Windows x64 PE 可执行文件。');
  } finally { await file.close(); }
}

function safeMember(name) {
  if (!name || name.length > 240) return false;
  const parts = name.replace(/\/$/, '').split('/');
  return parts.every((p) => /^[\w][\w .-]*$/.test(p) && !/[. ]$/.test(p) && !/^(?:aux|con|prn|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p));
}

function checkArchiveListing(list, verbose, asset) {
  const lines = (s) => String(s || '').split(/\r?\n/).filter(Boolean);
  const names = lines(list);
  const details = lines(verbose);
  if (!names.length || names.length > MAX_ENTRIES || names.length !== details.length) throw integrity('压缩包条目数量异常。');
  let expanded = 0;
  const seen = new Map();
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const canonical = name.replace(/\/$/, '').toLowerCase();
    const line = details[i];
    // bsdtar: permissions, link count, owner, group, size, localized date and name.
    const fields = /^([-d])[rwxstST-]{9}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+/.exec(line);
    if (!safeMember(name) || seen.has(canonical) || !fields || /\s(?:->|link to)\s/.test(line) || !line.endsWith(` ${name}`)) {
      throw integrity('压缩包含非法路径、链接或特殊条目。');
    }
    const size = Number(fields[2]);
    expanded += size;
    if (!Number.isSafeInteger(expanded) || expanded > MAX_EXPANDED_BYTES) throw integrity('压缩包展开字节超过上限。');
    seen.set(canonical, fields[1]);
    if (name === asset.archive.member && (fields[1] !== '-' || size !== asset.exe.size)) throw integrity();
  }
  if (!names.includes(asset.archive.member)) throw integrity('压缩包缺少固定的 Windows x64 运行文件。');
  for (const path of seen.keys()) {
    let slash = path.indexOf('/');
    while (slash >= 0) {
      if (seen.get(path.slice(0, slash)) === '-') throw integrity('压缩包路径冲突。');
      slash = path.indexOf('/', slash + 1);
    }
  }
}

async function findImportFiles(dir, signal) {
  let count = 0;
  const found = {};
  const keys = new Map(FILE_KEYS.map((key) => [NAMES[key], key]));
  async function walk(path, depth) {
    if (depth > 8) throw integrity('导入目录层级超过上限。');
    for await (const entry of await opendir(path)) {
      checkAbort(signal);
      if (++count > MAX_ENTRIES) throw integrity('导入目录条目数量超过上限。');
      const p = join(path, entry.name);
      const info = await lstat(p);
      if (info.isDirectory()) await walk(p, depth + 1);
      else if (info.isFile() && info.nlink === 1) {
        const key = keys.get(entry.name);
        if (key) {
          if (found[key]) throw integrity('导入目录包含重复模型或运行文件。');
          found[key] = p;
        }
      } else throw integrity('导入目录包含链接或特殊条目。');
    }
  }
  await walk(dir, 0);
  if (FILE_KEYS.some((key) => !found[key])) throw integrity('缺少 model.int8.onnx、tokens.txt 或 sherpa-onnx-offline.exe。');
  return found;
}

export function parseSherpaOutput(stdout, stderr = '', { jsonOnly = false } = {}) {
  const lines = (raw) => String(raw || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  // Upstream sherpa-offline writes AsJsonString to stderr, including empty text for silence.
  for (const raw of [stderr, stdout]) {
    const texts = [];
    for (const line of lines(raw)) {
      if (!line.startsWith('{')) continue;
      try {
        const obj = JSON.parse(line);
        if (typeof obj.text === 'string') texts.push(obj.text.trim());
      } catch { /* log line, not a result */ }
    }
    if (texts.length) return texts.filter(Boolean).join(' ');
  }
  if (jsonOnly) throw error('execution', '本机转写进程未返回有效的 JSON 识别结果。');
  return lines(stdout).filter((line) => !/^(?:\{|Creating recognizer|Elapsed|Wave filename|Num threads|Started|Done|Real time factor|Audio duration|recognizer created|OfflineRecognizerConfig|parse-options\.cc|decoding method|----+)|\.wav["']?$/i.test(line)).join(' ');
}

export function createLocalAsrManager({
  root, signal: lifeSignal, fetchFn = globalThis.fetch, execFileFn = execFileAsync,
  platform = process.platform, arch = process.arch, systemRoot = process.env.SystemRoot,
  assets = TRUSTED_ASR_ASSETS, // Trusted constructor-only fixture seam; never populated from prepare payloads.
} = {}) {
  const supported = platform === 'win32' && arch === 'x64';
  const baseDir = root ? join(resolve(root), 'local-asr') : null;
  const versionsDir = baseDir && join(baseDir, 'versions');
  const currentFile = baseDir && join(baseDir, 'current');
  const system32 = /^[a-z]:[\\/]/i.test(systemRoot || '') ? win32.join(systemRoot, 'System32') : null;
  const tarExe = system32 && win32.join(system32, 'tar.exe');
  const manifest = verifiedManifest(assets);
  const known = [...manifest.values()];
  const verifiedStatCache = new Map();
  let currentId = null;
  let initialization;
  let active;
  let queued;
  const listeners = new Set();
  let state = supported ? { phase: 'unprepared', totalBytes: ESTIMATED_TOTAL_BYTES } : { phase: 'unavailable' };

  function snapshot() {
    return { ...state, supported, source: supported ? 'plugin' : 'host', ready: currentId !== null, ...(currentId ? { assetId: currentId } : {}) };
  }
  function emit() {
    const snap = snapshot();
    for (const listener of [...listeners]) {
      try { listener(snap); } catch { /* subscriber errors cannot affect publication */ }
    }
  }
  function status() { void initialize(); return snapshot(); }

  async function requireDirectory(path, create = false) {
    if (create) await mkdir(path, { recursive: true });
    if (!(await lstat(path)).isDirectory()) throw integrity('资产目录不能是链接或特殊路径。');
  }

  async function verifyVersion(id, signal, { useStatCache = false } = {}) {
    const asset = manifest.get(id);
    if (!asset) throw integrity('请求的本机转写资产版本不在受信任清单中。');
    const dir = join(versionsDir, id);
    try {
      for (const path of [baseDir, versionsDir, dir]) await requireDirectory(path);
      // Only these verified files may sit next to the executable (Windows loader search order).
      const seen = new Set();
      for await (const entry of await opendir(dir)) {
        if (!Object.values(NAMES).includes(entry.name)) throw integrity('资产目录包含未验证文件。');
        seen.add(entry.name);
      }
      if (seen.size !== FILE_KEYS.length) throw integrity('请求的本机转写资产版本不完整。');
      const stats = await Promise.all(FILE_KEYS.map(async (key) => {
        const p = join(dir, NAMES[key]);
        const s = await lstat(p);
        if (!s.isFile() || s.nlink !== 1 || s.size !== asset[key].size) throw integrity();
        return [key, { size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino }];
      }));
      const cached = useStatCache ? verifiedStatCache.get(id) : null;
      const cacheHit = cached && FILE_KEYS.every((key, idx) => {
        const cur = stats[idx][1];
        const prev = cached[key];
        return prev && prev.size === cur.size && prev.mtimeMs === cur.mtimeMs && prev.ctimeMs === cur.ctimeMs && prev.ino === cur.ino;
      });
      if (!cacheHit) {
        await Promise.all(FILE_KEYS.map((key) => verifyFile(join(dir, NAMES[key]), [asset[key]], signal)));
        await verifyX64(join(dir, NAMES.exe));
        verifiedStatCache.set(id, Object.fromEntries(stats));
      }
      checkAbort(signal);
      return dir;
    } catch (err) {
      verifiedStatCache.delete(id);
      if (err?.code === 'ENOENT') throw integrity('请求的本机转写资产版本缺失。');
      throw err;
    }
  }

  async function verifyAndCopy(found, stage, signal, expected = known) {
    await mkdir(stage);
    const exe = join(stage, NAMES.exe);
    const info = await verifyFile(found.exe, expected.map((asset) => asset.exe), signal, exe);
    await verifyX64(exe);
    const asset = expected.find((entry) => entry.exe === info);
    // When a known archive or mirror supplied the version, still verify the bytes staged for publication.
    await verifyFile(found.model, [asset.model], signal, join(stage, NAMES.model));
    await verifyFile(found.tokens, [asset.tokens], signal, join(stage, NAMES.tokens));
    return asset;
  }

  async function publish(stage, asset, staging, signal, beforeCommit = () => {}) {
    await requireDirectory(versionsDir, true);
    const target = join(versionsDir, asset.id);
    let exists = true;
    try { await lstat(target); } catch (err) { if (err.code !== 'ENOENT') throw err; exists = false; }
    if (exists) {
      try { await verifyVersion(asset.id, signal); }
      catch (err) {
        if (err?.reason !== 'integrity') throw err;
        // Quarantine damaged version directory so UI redownload can repair it cleanly.
        const broken = join(versionsDir, `.broken-${asset.id}-${randomUUID()}`);
        await renameRetry(target, broken, signal);
        await clean(broken).catch(() => {});
        await renameRetry(stage, target, signal);
      }
    } else {
      try { await renameRetry(stage, target, signal); }
      catch (err) {
        checkAbort(signal);
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(err.code)) throw err;
        // A same-version publisher may have won; accept only after verifying its contents.
        await verifyVersion(asset.id, signal);
      }
    }
    const pointer = join(staging, 'current.next');
    await writeFile(pointer, `${asset.id}\n`, { flag: 'wx', mode: 0o600, signal });
    checkAbort(signal);
    beforeCommit(); // A pointer swap in flight is the commit point; cancellation loses here.
    await renameRetry(pointer, currentFile);
    currentId = asset.id;
  }

  function initialize() {
    if (!supported || !baseDir) return Promise.resolve();
    return initialization ??= (async () => {
      try {
        await requireDirectory(baseDir);
        if (!active) {
          for await (const entry of await opendir(baseDir)) {
            if (/^\.staging-|^chunk-.*\.wav$/i.test(entry.name)) await clean(join(baseDir, entry.name)).catch(() => {});
          }
        }
        let info;
        try { info = await lstat(currentFile); } catch (err) { if (err.code !== 'ENOENT') throw err; }
        if (info) {
          if (!info.isFile() || info.nlink !== 1 || info.size !== 65) throw integrity();
          const pointer = await open(currentFile, 'r');
          const raw = Buffer.alloc(66);
          let bytesRead;
          try { ({ bytesRead } = await pointer.read(raw)); } finally { await pointer.close(); }
          const id = raw.subarray(0, 64).toString('ascii');
          if (bytesRead !== 65 || raw[64] !== 10 || !SHA256.test(id) || !raw.subarray(0, 64).equals(Buffer.from(id))) throw integrity();
          await verifyVersion(id, lifeSignal);
          currentId = id;
        } else {
          const legacy = join(baseDir, 'ready');
          await requireDirectory(legacy);
          const staging = join(baseDir, `.staging-${randomUUID()}`);
          await mkdir(staging);
          try {
            const stage = join(staging, 'version');
            const asset = await verifyAndCopy(await findImportFiles(legacy, lifeSignal), stage, lifeSignal);
            await publish(stage, asset, staging, lifeSignal);
          } finally { await clean(staging); }
        }
        if (!active && state.phase === 'unprepared') state = { phase: 'ready', percent: 100 };
      } catch { /* absent or invalid assets are not eligible for inference */ }
      if (currentId) emit();
    })();
  }

  async function clean(path) {
    await rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }

  async function download(url, dest, spec, signal, progress) {
    const idle = new AbortController();
    const combined = combine(signal, idle.signal);
    let timer;
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), 30_000); };
    touch();
    try {
      // Inspect every Location before fetching it; only HTTP loopback is allowed.
      let next = new URL(url);
      let res;
      const redirects = new Set([301, 302, 303, 307, 308]);
      for (let hops = 0; ; hops++) {
        checkAbort(combined);
        if (!allowedUrl(next) || hops > 5) throw error('http', '下载重定向地址无效或过多。');
        res = await fetchFn(next.href, { signal: combined, redirect: 'manual', headers: { 'accept-encoding': 'identity' } });
        if (!redirects.has(res.status)) break;
        const location = res.headers?.get('location');
        await res.body?.cancel?.().catch(() => {});
        try { if (!location) throw Error(); next = new URL(location, next); }
        catch { throw error('http', '下载重定向地址无效。'); }
        touch();
      }
      try {
        if (!res.ok) throw error('http', `下载地址返回 HTTP ${res.status}。`);
        if (res.url && !allowedUrl(new URL(res.url))) throw error('http', '下载地址重定向至不支持的位置。');
        if (res.headers?.get('content-type')?.toLowerCase().includes('text/html')) throw error('http', '下载地址返回网页而非资产。');
        const encoding = res.headers?.get('content-encoding')?.trim().toLowerCase();
        const length = res.headers?.get('content-length');
        if ((!encoding || encoding === 'identity') && length != null && (!/^\d+$/.test(length) || Number(length) !== spec.size)) throw integrity();
        if (!res.body) throw integrity('下载响应为空。');
        const { meter, finish } = fileMeter(spec.size, createHash('sha256'), (n) => { touch(); progress(n); });
        await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(dest, { flags: 'wx', mode: 0o600 }), { signal: combined });
        if (finish() !== spec.sha256) throw integrity();
      } catch (err) {
        await res.body?.cancel?.().catch(() => {});
        throw err;
      }
    } catch (err) {
      if (signal.aborted) throw abortError();
      if (idle.signal.aborted) throw error('timeout', '下载空闲超时。');
      if (err.reason) throw err;
      if (STORAGE_CODES.has(err.code)) throw storage();
      throw error('network', '无法下载本机转写资产。请检查网络连接或镜像地址。');
    } finally { clearTimeout(timer); }
  }

  async function downloadCandidates(urls, dest, spec, signal, progress) {
    let lastErr;
    for (const url of [...new Set(urls.filter(Boolean))]) {
      checkAbort(signal);
      let written = 0;
      const track = (n) => { written += n; progress(n); };
      try {
        await download(url, dest, spec, signal, track);
        return;
      } catch (err) {
        if (isAbort(err) || signal.aborted || err?.reason === 'storage') throw err;
        if (written > 0) progress(-written);
        await clean(dest).catch(() => {});
        lastErr = err;
      }
    }
    throw lastErr || error('network', '无法下载本机转写资产。请检查网络连接或镜像地址。');
  }

  async function extract(archive, output, asset, signal) {
    if (!tarExe) throw error('execution', '未找到可用的 Windows System32 tar 路径。');
    const opts = { signal, shell: false, windowsHide: true, maxBuffer: MAX_TOOL_OUTPUT };
    async function tar(args, timeout, isListing = false) {
      checkAbort(signal);
      try { return (await execFileFn(tarExe, args, { ...opts, timeout })).stdout; }
      catch (err) {
        if (isAbort(err) || signal.aborted) throw abortError();
        if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw integrity('压缩包列表超过上限。');
        if (err.killed && err.signal === 'SIGTERM') throw error('timeout', 'Windows System32 tar 解压超时。');
        if (isListing) throw integrity('无法读取受信任压缩包，文件可能已损坏。');
        throw error('execution', '无法使用 Windows System32 tar 解压受信任压缩包。');
      }
    }
    const names = await tar(['-tf', archive], 90_000, true);
    const details = await tar(['-tvf', archive], 90_000, true);
    checkArchiveListing(names, details, asset);
    await mkdir(output);
    await tar(['-xf', archive, '-C', output, asset.archive.member], 120_000, false);
    const member = join(output, asset.archive.member);
    for (let dir = dirname(member); dir !== output; dir = dirname(dir)) await requireDirectory(dir);
    return member;
  }

  async function obtain(options, staging, signal) {
    const { localPath, mirrorUrl } = options;
    const extracting = (percent) => { state = { ...state, phase: 'extracting', step: 'extract', percent }; emit(); };
    const stage = join(staging, 'version');
    let found;
    let candidates = known;
    if (localPath != null && localPath !== '') {
      const local = validateLocalPath(localPath);
      if (!local) throw integrity('本地资产路径无效（需要绝对路径；引号必须配对）。');
      const info = await lstat(local).catch((err) => {
        if (err.code === 'ENOENT') throw integrity('本地资产路径不存在。');
        throw err;
      });
      extracting(60);
      if (info.isDirectory()) found = await findImportFiles(local, signal);
      else if (info.isFile()) {
        // A trusted release archive contains the CLI, not the model. The pinned model/tokens are adjacent.
        const archive = join(staging, 'local.tar.bz2');
        const match = await verifyFile(local, known.map((asset) => asset.archive), signal, archive);
        const asset = known.find((entry) => entry.archive === match);
        candidates = [asset];
        const adjModel = join(dirname(local), NAMES.model);
        const adjTokens = join(dirname(local), NAMES.tokens);
        for (const adj of [adjModel, adjTokens]) {
          await lstat(adj).catch((err) => {
            if (err.code === 'ENOENT') throw integrity('本地导入缺少同目录下的 model.int8.onnx 或 tokens.txt。');
            throw err;
          });
        }
        found = { model: adjModel, tokens: adjTokens, exe: await extract(archive, join(staging, 'extract'), asset, signal) };
      } else throw integrity('本地资产路径不是普通文件或目录。');
    } else {
      const mirror = mirrorUrl ? validateMirrorUrl(mirrorUrl) : null;
      if (mirrorUrl && !mirror) throw error('http', '镜像地址无效：仅支持 HTTPS 或本机回环 HTTP。');
      const asset = known[0];
      candidates = [asset];
      const expected = totalBytes(asset);
      let bytes = 0;
      const progress = (n) => {
        if (signal.aborted) return;
        bytes = Math.max(0, bytes + n);
        state = { ...state, downloadedBytes: bytes, totalBytes: expected, percent: Math.min(94, Math.floor(bytes * 94 / expected)) };
        emit();
      };
      found = { model: join(staging, NAMES.model), tokens: join(staging, NAMES.tokens) };
      const releaseBase = asset.exe.url ? asset.exe.url.slice(0, asset.exe.url.lastIndexOf('/') + 1) : '';
      for (const key of ['model', 'tokens']) {
        const spec = asset[key];
        const urls = [mirror ? `${mirror}/${NAMES[key]}` : null, releaseBase ? `${releaseBase}${NAMES[key]}` : null, `${DEFAULT_MODELSCOPE_BASE}/${NAMES[key]}`, spec.url];
        await downloadCandidates(urls, found[key], spec, signal, progress);
      }
      const isModelScopeMirror = mirror && /^https:\/\/modelscope\.cn\//i.test(mirror);
      if (asset.exe.url) {
        // The CLI comes straight from its direct link: no 197 MB archive and nothing to extract.
        const cliUrls = [mirror && !isModelScopeMirror ? `${mirror}/${NAMES.exe}` : null, asset.exe.url];
        found.exe = join(staging, NAMES.exe);
        await downloadCandidates(cliUrls, found.exe, asset.exe, signal, progress);
      } else {
        const archive = join(staging, asset.archive.name);
        const cliUrls = [
          mirror && !isModelScopeMirror ? `${mirror}/${asset.archive.name}` : null,
          asset.archive.url,
          `https://ghfast.top/${asset.archive.url}`,
        ];
        await downloadCandidates(cliUrls, archive, asset.archive, signal, progress);
        checkAbort(signal);
        extracting(95);
        found.exe = await extract(archive, join(staging, 'extract'), asset, signal);
      }
    }
    const version = await verifyAndCopy(found, stage, signal, candidates);
    return { version, stage };
  }

  async function run(job, options) {
    const signal = combine(job.controller.signal, lifeSignal);
    const staging = join(baseDir, `.staging-${randomUUID()}`);
    let next;
    try {
      await initialize();
      checkAbort(signal);
      await requireDirectory(baseDir, true);
      await mkdir(staging);
      const { version, stage } = await obtain(options, staging, signal);
      await publish(stage, version, staging, signal, () => { job.committing = true; });
      next = { ...state, phase: 'ready', percent: 100 };
      delete next.step;
    } catch (err) {
      if (isAbort(err) || (!job.committing && signal.aborted)) next = { phase: 'cancelled' };
      else {
        const diagnostic = err.reason ? err : STORAGE_CODES.has(err.code) ? storage() : error('unknown', '无法准备本机转写资产。');
        next = { phase: 'failed', reason: diagnostic.reason, errorMessage: diagnostic.message };
      }
    }
    try { await clean(staging); }
    catch { next = { phase: 'failed', reason: 'storage', errorMessage: '无法清理本次本机转写准备的临时文件。' }; }
    const retry = queued;
    queued = undefined;
    active = undefined;
    if (retry && !lifeSignal?.aborted) launch(retry);
    else { state = next; emit(); }
  }

  function launch(options) {
    const job = { controller: new AbortController(), committing: false };
    active = job;
    state = { phase: 'downloading', step: 'download', percent: 0, ...(!options.localPath ? { totalBytes: totalBytes(known[0]) } : {}) };
    job.done = run(job, options);
    emit();
  }

  async function pinVersion(id) {
    if (!supported || !baseDir) throw integrity('本机转写资产在当前平台不可用。');
    if (id === undefined) { await initialize(); id = currentId; }
    if (!id) throw integrity('本机 SenseVoice 未就绪，未找到可用的资产版本。');
    try { await verifyVersion(id, lifeSignal); }
    catch (err) {
      if (currentId === id) {
        currentId = null;
        if (state.phase === 'ready') state = { phase: 'unprepared', totalBytes: ESTIMATED_TOTAL_BYTES };
        emit();
      }
      if (err.reason || isAbort(err)) throw err;
      throw storage();
    }
    return Object.freeze({ id, transcribeWavBytes: (wav, signal) => transcribe(id, wav, combine(lifeSignal, signal)) });
  }

  async function transcribe(id, wav, signal) {
    checkAbort(signal);
    let dir;
    const name = `chunk-${randomUUID()}.wav`;
    const wavPath = join(baseDir, name);
    let created = false;
    try {
      dir = await verifyVersion(id, signal, { useStatCache: true });
      created = true;
      await writeFile(wavPath, wav, { flag: 'wx', mode: 0o600, signal });
    } catch (err) {
      if (created) await clean(wavPath).catch(() => {});
      if (err.reason || isAbort(err)) throw err;
      throw storage();
    }
    try {
      checkAbort(signal);
      // C++ CLI uses narrow argv; use ASCII paths relative to the Unicode-safe CreateProcess cwd.
      const { stdout, stderr } = await execFileFn(join(dir, NAMES.exe), [
        `--sense-voice-model=${NAMES.model}`, `--tokens=${NAMES.tokens}`, '--sense-voice-use-itn=true', '--num-threads=4', `../../${name}`,
      ], {
        signal, cwd: dir, shell: false, windowsHide: true, timeout: 60_000, maxBuffer: MAX_TOOL_OUTPUT,
        ...(system32 ? { env: { SystemRoot: systemRoot, Path: system32 } } : {}),
      });
      checkAbort(signal);
      return parseSherpaOutput(stdout, stderr, { jsonOnly: true });
    } catch (err) {
      if (signal?.aborted || isAbort(err)) throw abortError();
      if (err.reason === 'execution') throw err;
      if (err.killed && err.signal === 'SIGTERM') throw error('execution', '本机转写进程执行超时。');
      throw error('execution', '本机转写进程未能启动或正常退出。请检查 Windows 安全软件及运行权限。');
    } finally { await clean(wavPath).catch(() => {}); }
  }

  async function isReady() {
    await initialize();
    if (!currentId) return false;
    try { await pinVersion(currentId); return true; } catch { return false; }
  }

  async function waitReady(signal, id) {
    const combined = combine(lifeSignal, signal);
    checkAbort(combined);
    if (id !== undefined) { await withAbort(pinVersion(id), combined); return true; }
    await withAbort(initialize(), combined);
    for (;;) {
      if (await withAbort(isReady(), combined)) return true;
      const job = active;
      if (!job || (job.controller.signal.aborted && !queued)) break;
      await withAbort(job.done, combined);
    }
    throw error(state.reason || state.phase, `本机 SenseVoice 未就绪（${state.phase}${state.reason ? `/${state.reason}` : ''}）。${state.errorMessage || '请先准备本机转写模型。'}`);
  }

  return {
    supported, status, isReady, waitReady, pinVersion,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    startDownload(options = {}) {
      if (!supported) throw Error('当前平台暂不支持插件自动下载本机模型（仅支持 Windows x64）。');
      if (!baseDir) throw Error('未配置插件数据目录，无法下载本机模型。');
      if (lifeSignal?.aborted) throw abortError();
      const request = { localPath: options.localPath, mirrorUrl: options.mirrorUrl };
      if (active) {
        if (!active.controller.signal.aborted || queued) return { ...snapshot(), started: false };
        queued = request;
        state = { phase: 'preparing', step: 'download', percent: 0, ...(!request.localPath ? { totalBytes: totalBytes(known[0]) } : {}) };
        emit();
        return { ...snapshot(), started: true, queued: true };
      }
      launch(request);
      return { ...snapshot(), started: true };
    },
    cancelDownload() {
      const cancelled = Boolean(queued || (active && !active.committing && !active.controller.signal.aborted));
      if (cancelled) {
        queued = undefined;
        active.controller.abort();
        state = { phase: 'cancelled' };
        emit();
      }
      return { ...snapshot(), cancelled };
    },
    async transcribeWaveBuffer(wav, signal) { return (await pinVersion()).transcribeWavBytes(wav, signal); },
  };
}
