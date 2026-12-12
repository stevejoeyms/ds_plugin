// Publish the trusted local ASR assets as a GitHub prerelease that the plugin can
// download directly (no 197 MB archive, works on networks where HuggingFace is blocked).
//
//   node scripts/publish-asr-assets.mjs --src <dir with model.int8.onnx, tokens.txt, sherpa-onnx-offline.exe> [--tag <tag>] [--dry-run]
//
// Every file is verified against the pinned manifest in package/asr-assets.js before upload,
// and against the size/digest GitHub reports afterwards. The release is published as a
// PRERELEASE on purpose: scripts/install.ps1 resolves /releases/latest and expects a
// DSH-Portable zip there, so this asset release must never become "latest".
// The token comes from `git credential fill` and is never written to disk or printed.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { TRUSTED_ASR_ASSETS } from '../package/asr-assets.js';

const OWNER = 'stevejoeyms/dsh_package';
const API = 'https://api.github.com';
const UPLOADS = 'https://uploads.github.com';
const DEFAULT_TAG = 'asr-sensevoice-int8-v1';
const args = process.argv.slice(2);
const arg = (name) => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
const DRY = args.includes('--dry-run');
const tag = arg('--tag') || DEFAULT_TAG;
const src = arg('--src');
if (!src) { console.error('usage: --src <asset dir> [--tag <tag>] [--dry-run]'); process.exit(2); }

const asset = TRUSTED_ASR_ASSETS[0];
const files = [
  { name: 'model.int8.onnx', ...asset.model },
  { name: 'tokens.txt', ...asset.tokens },
  { name: 'sherpa-onnx-offline.exe', ...asset.exe },
];

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

// `git credential fill` reads the query from stdin, so pipe it instead of using execFile.
function credential() {
  return new Promise((ok, fail) => {
    const child = spawn('git', ['credential', 'fill'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? ok(out) : fail(new Error('git credential fill exited ' + code))));
    child.stdin.end('protocol=https\nhost=github.com\n\n');
  });
}

let auth;
try {
  const filled = await credential();
  const password = /^password=(.+)$/m.exec(filled)?.[1];
  if (!password) throw new Error('no password');
  auth = password;
} catch {
  console.error('No GitHub credential for github.com is available (run: git credential fill).');
  process.exit(1);
}

const headers = { authorization: 'Bearer ' + auth, accept: 'application/vnd.github+json', 'user-agent': 'dsh-meeting-workspace-publish' };
async function api(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  if (!res.ok) throw new Error(`${init.method || 'GET'} ${url} -> HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.status === 204 ? null : res.json();
}

// 1. Verify local bytes against the trusted manifest before anything leaves this machine.
for (const file of files) {
  const path = resolve(join(src, file.name));
  const info = await lstat(path);
  if (!info.isFile() || info.size !== file.size) throw new Error(`${file.name}: size ${info.size} != trusted ${file.size}`);
  const digest = await sha256(path);
  if (digest !== file.sha256) throw new Error(`${file.name}: sha256 ${digest} != trusted ${file.sha256}`);
  console.log(`verified ${file.name} (${info.size} bytes)`);
}

const sums = files.map((f) => `${f.sha256}  ${f.name}`).join('\n') + '\n';
const body = [
  '# 本机转写资产（dsh-meeting-workspace 下载源）',
  '',
  '供会议助手插件「下载本机转写模型」直接拉取的三个文件；与插件受信任清单中的 SHA-256 逐一对应。',
  '',
  '| 文件 | 字节 | SHA-256 |', '| --- | --- | --- |',
  ...files.map((f) => `| \`${f.name}\` | ${f.size} | \`${f.sha256}\` |`),
  '',
  '## 来源与许可',
  '- `model.int8.onnx`、`tokens.txt`：`sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`（csukuangfj，HuggingFace 提交 `2365baeacb507f821a0c8120fcee3d484dba7a07`），模型源自 FunAudioLLM SenseVoice（MIT License, Copyright (c) 2025 FunASR）。',
  '- `sherpa-onnx-offline.exe`：取自 k2-fsa/sherpa-onnx `v1.12.23` 官方发布包 `sherpa-onnx-v1.12.23-win-x64-static.tar.bz2`（Apache License 2.0）。',
  '- 再分发前请自行确认上游许可条款。',
  '',
  '> 本 Release 标记为预发布，以免被 `/releases/latest` 解析为 DSH 主安装包。',
].join('\n');

if (DRY) { console.log('dry run: local files verified; would publish tag ' + tag); process.exit(0); }

// 2. Find or create the release (draft until every asset is verified). Drafts are invisible to
// the by-tag endpoint, so search the authenticated list to stay idempotent across reruns.
let release;
const listed = await api(`${API}/repos/${OWNER}/releases?per_page=100`);
release = listed.find((item) => item.tag_name === tag);
if (!release) {
  release = await api(`${API}/repos/${OWNER}/releases`, { method: 'POST', body: JSON.stringify({ tag_name: tag, target_commitish: 'main', name: '本机转写资产 SenseVoice int8（插件下载源）', body, draft: true, prerelease: true }) });
  console.log('created draft release id ' + release.id);
} else console.log('found existing release id ' + release.id + (release.draft ? ' (draft)' : ''));

// 3. Upload each missing or mismatched asset, then verify what GitHub stored.
const uploads = [{ name: 'SHA256SUMS.txt', bytes: () => Readable.from([sums]), size: Buffer.byteLength(sums), sha256: createHash('sha256').update(sums).digest('hex') },
  ...files.map((f) => ({ ...f, bytes: () => createReadStream(resolve(join(src, f.name))) }))];
for (const file of uploads) {
  let have = (release.assets || []).find((a) => a.name === file.name);
  const ok = have && have.size === file.size && (!have.digest || have.digest === 'sha256:' + file.sha256);
  if (have && !ok) { await api(`${API}/repos/${OWNER}/releases/assets/${have.id}`, { method: 'DELETE' }); have = null; }
  if (have) { console.log('asset already present: ' + file.name); continue; }
  console.log(`uploading ${file.name} (${file.size} bytes)...`);
  const res = await fetch(`${UPLOADS}/repos/${OWNER}/releases/${release.id}/assets?name=${encodeURIComponent(file.name)}`, {
    method: 'POST', duplex: 'half', headers: { ...headers, 'content-type': 'application/octet-stream', 'content-length': String(file.size) }, body: file.bytes(),
  });
  if (!(res.status >= 200 && res.status < 300)) throw new Error(`upload ${file.name} -> HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  console.log('uploaded ' + file.name);
}

// 4. Verify stored assets by size and the digest GitHub computed server-side.
release = await api(`${API}/repos/${OWNER}/releases/${release.id}`);
for (const file of uploads) {
  const stored = release.assets.find((a) => a.name === file.name);
  if (!stored || stored.size !== file.size || (stored.digest && stored.digest !== 'sha256:' + file.sha256))
    throw new Error(`stored asset ${file.name} does not match the trusted bytes`);
  console.log(`stored ok: ${file.name} digest=${stored.digest || 'n/a'}`);
}

// 5. Publish (still flagged prerelease so it never becomes the repo's "latest" release).
if (release.draft) {
  release = await api(`${API}/repos/${OWNER}/releases/${release.id}`, { method: 'PATCH', body: JSON.stringify({ draft: false, prerelease: true, body }) });
  console.log('published prerelease ' + tag);
}
console.log(`release url: ${release.html_url}`);
for (const file of files) console.log(`${file.name}: https://github.com/${OWNER}/releases/download/${tag}/${file.name}`);
