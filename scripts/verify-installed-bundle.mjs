import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { access, readFile, readdir, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));

function parseArgs(argv) {
  const opts = { installed: '', staged: '', manifest: '' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--installed') opts.installed = argv[++i] ?? '';
    else if (arg === '--staged') opts.staged = argv[++i] ?? '';
    else if (arg === '--manifest') opts.manifest = argv[++i] ?? '';
    else {
      console.error('Unknown argument: ' + arg);
      process.exit(2);
    }
  }
  if (!opts.installed) {
    console.error('Usage: node scripts/verify-installed-bundle.mjs --installed <dir> [--staged <dir> | --manifest <path>]');
    process.exit(2);
  }
  return opts;
}

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else files.push(full);
  }
  return files;
}

const opts = parseArgs(process.argv.slice(2));
const installedDir = resolve(opts.installed);
let tempStagedDir = '';

try {
  let stagedDir = opts.staged ? resolve(opts.staged) : '';
  let manifestPath = opts.manifest ? resolve(opts.manifest) : '';

  if (!stagedDir && !manifestPath) {
    const { stdout } = await execFileAsync(process.execPath, [join(root, 'scripts', 'stage-meeting-bundle.mjs')], { cwd: root });
    stagedDir = stdout.trim().split(/\r?\n/).pop();
    tempStagedDir = stagedDir;
  }
  if (!manifestPath && stagedDir) manifestPath = join(stagedDir, 'manifest-sha256.json');
  if (!stagedDir && manifestPath) stagedDir = dirname(manifestPath);

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const expectedPkg = JSON.parse(await readFile(join(root, 'plugins', 'meeting-workspace', 'package.json'), 'utf8'));
  const installedPkg = JSON.parse(await readFile(join(installedDir, 'package.json'), 'utf8'));

  const versionMatch = installedPkg.name === expectedPkg.name && installedPkg.version === expectedPkg.version;
  const missing = [];
  const mismatched = [];
  const expectedFiles = Object.keys(manifest.files || {});

  for (const rel of expectedFiles) {
    const target = join(installedDir, rel);
    try {
      const content = await readFile(target);
      if (rel === 'package.json') {
        const stagedPkg = JSON.parse(await readFile(join(stagedDir, 'package.json'), 'utf8'));
        const actualPkg = JSON.parse(content.toString('utf8'));
        if (JSON.stringify(stagedPkg) !== JSON.stringify(actualPkg)) {
          mismatched.push({ file: rel, reason: 'package.json content mismatch' });
        }
        continue;
      }
      const sha256 = createHash('sha256').update(content).digest('hex');
      const spec = manifest.files[rel];
      if (content.length !== spec.bytes || sha256 !== spec.sha256) {
        mismatched.push({ file: rel, expectedBytes: spec.bytes, actualBytes: content.length, expectedSha256: spec.sha256, actualSha256: sha256 });
      }
    } catch {
      missing.push(rel);
    }
  }

  const expectedSet = new Set([...expectedFiles, 'manifest-sha256.json']);
  const unexpected = [];
  const unresolvedImports = [];
  const codeExts = /\.(js|mjs|cjs|cs|ps1|json)$/i;

  for (const full of await walk(installedDir)) {
    const rel = relative(installedDir, full).split('\\').join('/');
    if (!expectedSet.has(rel) && codeExts.test(rel)) unexpected.push(rel);
    if (rel.endsWith('.js')) {
      const text = await readFile(full, 'utf8');
      for (const match of text.matchAll(/from\s+'(\.\.?\/[^']+)'/g)) {
        const target = join(dirname(full), match[1]);
        try { await access(target); }
        catch { unresolvedImports.push(relative(installedDir, target).split('\\').join('/') + ' (imported by ' + rel + ')'); }
      }
    }
  }

  const ok = versionMatch && missing.length === 0 && mismatched.length === 0 && unexpected.length === 0 && unresolvedImports.length === 0;
  const report = {
    ok,
    installedDir,
    expectedVersion: expectedPkg.version,
    installedVersion: installedPkg.version,
    versionMatch,
    checkedFiles: expectedFiles.length,
    missing,
    mismatched,
    unexpected,
    unresolvedImports,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!ok) process.exit(1);
} finally {
  if (tempStagedDir) await rm(tempStagedDir, { recursive: true, force: true }).catch(() => {});
}
