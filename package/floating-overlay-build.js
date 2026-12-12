import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const native = fileURLToPath(new URL('./native/', import.meta.url));
const sources = ['MeetingFloatingCapsule.cs', 'MeetingFloatingCapsule.Surface.cs', 'MeetingFloatingCapsule.Window.cs'].map(name => join(native, name));
const manifest = join(native, 'MeetingFloatingCapsule.manifest');
const usable = async file => { try { const info = await stat(file); return info.isFile() && info.size > 0; } catch (err) { if (err.code === 'ENOENT') return false; throw err; } };

export async function compileFloatingOverlay({ dataDir, signal } = {}) {
  if (process.platform !== 'win32' || !isAbsolute(dataDir ?? '')) throw Error('Windows 浮窗需要有效的本机数据目录。');
  signal?.throwIfAborted();
  const framework = join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', process.arch === 'ia32' ? 'Framework' : 'Framework64', 'v4.0.30319');
  const compiler = join(framework, 'csc.exe');
  const bin = join(dataDir, 'bin');
  const references = ['System.Web.Extensions.dll', 'System.Xaml.dll'].map(name => join(framework, name)).concat(
    ['WindowsBase.dll', 'PresentationCore.dll', 'PresentationFramework.dll', 'UIAutomationTypes.dll'].map(name => join(framework, 'WPF', name)));
  const options = ['/nologo', '/target:winexe', '/optimize+', '/warnaserror+', '/codepage:65001', '/platform:anycpu'];
  const hash = createHash('sha256').update(JSON.stringify([framework, options, references]));
  for (const file of [...sources, manifest]) hash.update(createHash('sha256').update(await readFile(file)).digest());
  const cached = join(bin, `MeetingFloatingCapsule.${hash.digest('hex')}.exe`);
  if (await usable(cached)) return cached;
  await mkdir(bin, { recursive: true });
  const temp = join(bin, `.capsule-${randomUUID()}.exe`);
  try {
    await exec(compiler, [...options, ...references.map(ref => `/reference:${ref}`), `/win32manifest:${manifest}`, `/out:${temp}`, ...sources], {
      windowsHide: true, timeout: 30000, maxBuffer: 256 * 1024, signal,
    });
    signal?.throwIfAborted();
    try { await rename(temp, cached); }
    catch (err) { if (!await usable(cached)) throw err; }
    return cached;
  } finally { await rm(temp, { force: true }).catch(() => {}); }
}

export async function launchFloatingOverlay({ dataDir, signal } = {}) {
  const exe = await compileFloatingOverlay({ dataDir, signal });
  signal?.throwIfAborted();
  return spawn(exe, [String(process.pid), join(dataDir, 'overlay-state.json')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
}
