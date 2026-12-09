import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));

test('staged Desktop bundle carries every runtime module with a sha256 manifest', async () => {
  const { stdout } = await run(process.execPath, ['scripts/stage-meeting-bundle.mjs'], { cwd: root, timeout: 60000 });
  const bundle = stdout.trim().split(/\r?\n/).pop();
  try {
    const pkg = JSON.parse(await readFile(join(root, 'plugins/meeting-workspace/package.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(bundle, 'manifest-sha256.json'), 'utf8'));
    const files = Object.keys(manifest.files);
    // Every entry the plugin declares must be in the bundle, except the root-level contracts.
    for (const declared of pkg.files.filter((file) => file !== 'contracts')) {
      assert.ok(files.some((file) => file === declared || file.startsWith(declared + '/')), 'bundle is missing ' + declared);
    }
    for (const required of ['teams-monitor.js', 'recorder-errors.js', 'native/TeamsDetector.cs', 'native/teams-detector.ps1']) {
      assert.ok(files.includes(required), 'bundle is missing ' + required);
    }
    for (const entry of Object.values(manifest.files)) {
      assert.match(entry.sha256, /^[0-9a-f]{64}$/);
      assert.ok(entry.bytes > 0);
    }
    assert.equal((await stat(join(bundle, 'client.js'))).size > 0, true);
    const verify = await run(process.execPath, ['scripts/verify-installed-bundle.mjs', '--installed', bundle, '--staged', bundle], { cwd: root, timeout: 30000 });
    assert.equal(JSON.parse(verify.stdout).ok, true);
    if (process.platform === 'win32') {
      const dataDir = await mkdtemp(join(tmpdir(), 'mw-wpf-cache-'));
      try {
        const { compileFloatingOverlay } = await import(pathToFileURL(join(bundle, 'floating-overlay-build.js')).href);
        const compiled = await compileFloatingOverlay({ dataDir });
        assert.match(compiled, /MeetingFloatingCapsule\.[a-f0-9]{64}\.exe$/);
        const before = await stat(compiled);
        assert.equal(await compileFloatingOverlay({ dataDir }), compiled);
        assert.equal((await stat(compiled)).mtimeMs, before.mtimeMs, 'hot cache does not recompile');
        assert.equal(JSON.parse((await run(process.execPath, ['scripts/verify-installed-bundle.mjs', '--installed', bundle, '--staged', bundle], { cwd: root, timeout: 30000 })).stdout).ok, true);
      } finally { await rm(dataDir, { recursive:true, force:true, maxRetries:5, retryDelay:30 }); }
    }
    // Raw source directory has un-concatenated client.js and lacks contracts/, so verify must reject it.
    await assert.rejects(
      run(process.execPath, ['scripts/verify-installed-bundle.mjs', '--installed', join(root, 'plugins/meeting-workspace'), '--staged', bundle], { cwd: root, timeout: 30000 }),
      (err) => err.code === 1
    );
    // Tampering a staged file or adding an unexpected .js file must also fail verification.
    const { writeFile, appendFile } = await import('node:fs/promises');
    await appendFile(join(bundle, 'teams-monitor.js'), '\n// tamper\n');
    await writeFile(join(bundle, 'unexpected-extra.js'), 'export {};\n');
    await assert.rejects(
      run(process.execPath, ['scripts/verify-installed-bundle.mjs', '--installed', bundle, '--staged', bundle], { cwd: root, timeout: 30000 }),
      (err) => {
        const parsed = JSON.parse(err.stdout);
        return err.code === 1 && parsed.mismatched.some((x) => x.file === 'teams-monitor.js') && parsed.unexpected.includes('unexpected-extra.js');
      }
    );
  } finally {
    await rm(bundle, { recursive: true, force: true });
  }
});
