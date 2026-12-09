// Opt-in, Windows interactive-desktop smoke. This is not Desktop/host E2E.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const maxFrame = 32 * 1024;
const runId = randomUUID();
const dir = dirname(fileURLToPath(import.meta.url));
const active = new Set();
const timeout = 12_000;
const usage = `Usage: node scripts/windows-capsule-smoke.mjs --run [--uia-disposable-vm]
  --run                Show the newly compiled WPF helper on an interactive Windows desktop;
                       read only its HWND, DPI and geometry. No live meeting/host is used.
  --uia-disposable-vm  Also invoke its controls and set a synthetic draft through PID/HWND-scoped
                       UI Automation. Use only on a disposable, idle interactive VM.
Without --run, nothing is compiled or launched. No screenshots, clicks or keystrokes are sent.`;

async function eventually(label, check, interval = 60) {
  const end = Date.now() + timeout;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() >= end) throw Error(`Timed out: ${label}`);
    await delay(interval);
  }
}

function start(exe, placement) {
  const child = spawn(exe, [String(process.pid), placement], {
    cwd: dirname(exe), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  active.add(child);
  const frames = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let partial = Buffer.alloc(0), fault, outcome, stderrBytes = 0;
  const done = new Promise(resolveDone => child.once('close', (code, signal) => {
    active.delete(child);
    outcome = { code, signal };
    resolveDone(outcome);
  }));
  child.on('error', err => { fault ??= err; });
  child.stdin.on('error', err => { fault ??= err; });
  child.stdout.on('error', err => { fault ??= err; });
  child.stderr.on('error', err => { fault ??= err; });
  child.stderr.on('data', data => { stderrBytes += data.length; });
  child.stdout.on('data', data => {
    if (fault) return;
    try {
      partial = Buffer.concat([partial, data]);
      let lf;
      while ((lf = partial.indexOf(10)) >= 0) {
        assert(lf <= maxFrame && frames.length < 128, 'Helper stdout exceeded smoke limits');
        const frame = JSON.parse(decoder.decode(partial.subarray(0, lf)));
        assert(frame && frame.v === 1 && ['ready', 'action', 'closed'].includes(frame.type), 'Unexpected helper frame');
        frames.push(frame);
        partial = partial.subarray(lf + 1);
      }
      assert(partial.length <= maxFrame, 'Unterminated oversized helper stdout frame');
    } catch (err) { fault = err; }
  });
  return {
    child, done, frames,
    async frame(type, from = 0) {
      return eventually(`helper ${type} frame`, () => {
        if (fault) throw fault;
        const found = frames.slice(from).find(frame => frame.type === type);
        if (!found && outcome) throw Error(`Helper exited before its ${type} frame (exit ${outcome.code}, stderr ${stderrBytes} bytes)`);
        return found;
      });
    },
    async write(bytes) {
      if (fault) throw fault;
      await new Promise((resolveWrite, reject) => child.stdin.write(bytes, err => err ? reject(err) : resolveWrite()));
    },
    async send(frame) { await this.write(JSON.stringify({ v: 1, ...frame }) + '\n'); },
    async verifyClose() {
      await this.frame('closed');
      await eventually('helper exit', () => outcome);
      if (fault) throw fault;
      assert(outcome.code === 0 && outcome.signal === null, `Expected clean helper exit; got ${JSON.stringify(outcome)}`);
      assert.equal(frames.filter(x => x.type === 'ready').length, 1);
      assert.equal(frames.filter(x => x.type === 'closed').length, 1);
      assert.equal(frames.at(-1).type, 'closed');
      assert.equal(partial.length, 0);
      assert.equal(stderrBytes, 0, 'Unexpected helper stderr');
      return outcome.code;
    },
  };
}

function checkGeometry(snapshot, pid) {
  assert(Number(snapshot.hwnd) !== 0 && snapshot.pid === pid, 'HWND ownership mismatch');
  assert(snapshot.topmost && snapshot.noActivate && snapshot.perMonitorV2 && !snapshot.isForeground,
    'Expected a nonforeground topmost no-activate PerMonitorV2 HWND');
  const { bounds: b, work, dpi } = snapshot;
  assert(dpi > 0 && b.right > b.left && b.bottom > b.top, 'Invalid helper size or DPI');
  assert(b.left >= work.left && b.top >= work.top && b.right <= work.right && b.bottom <= work.bottom,
    'Helper bounds escaped the monitor work area');
  return { width: (b.right - b.left) * 96 / dpi, height: (b.bottom - b.top) * 96 / dpi };
}

function near(actual, expected, tolerance, label) {
  assert(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected} ± ${tolerance}, got ${actual}`);
}

async function run(uia) {
  const { compileFloatingOverlay } = await import('../plugins/meeting-workspace/floating-overlay-build.js');
  const dataDir = await mkdtemp(join(tmpdir(), 'meeting-capsule-smoke-'));
  const placement = join(dataDir, 'overlay-state.json');
  const report = { scope: 'standalone-wpf-helper (not installed Desktop/host E2E)', status: 'fail', checks: {}, windows: {} };
  try {
    const exe = await compileFloatingOverlay({ dataDir });
    assert.equal(dirname(exe), join(dataDir, 'bin'));
    assert.equal(await compileFloatingOverlay({ dataDir }), exe);
    report.checks.compileAndCachePath = 'pass';

    const framework = join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', process.arch === 'ia32' ? 'Framework' : 'Framework64', 'v4.0.30319');
    const probeExe = join(dataDir, 'capsule-smoke-probe.exe');
    await exec(join(framework, 'csc.exe'), ['/nologo', '/warnaserror+', '/target:exe', '/codepage:65001', `/out:${probeExe}`,
      ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map(name => `/reference:${join(framework, 'WPF', `${name}.dll`)}`),
      join(dir, 'windows-capsule-smoke-probe.cs')], { windowsHide: true, timeout: 30_000 });
    const probe = async (...args) => (await exec(probeExe, args.map(String), {
      cwd: dataDir, windowsHide: true, timeout: 5_000, maxBuffer: maxFrame,
    })).stdout.trim();
    const sample = async (helper, original) => {
      const s = JSON.parse(await probe('snapshot', helper.child.pid));
      checkGeometry(s, helper.child.pid);
      if (original) assert.equal(s.hwnd, original.hwnd, 'The helper replaced its HWND');
      return s;
    };
    const close = async (name, helper, snapshot) => {
      const exitCode = await helper.verifyClose();
      assert.equal(await probe('gone', helper.child.pid, snapshot.hwnd), 'true', 'Helper HWND survived close');
      report.checks[name] = { status: 'pass', exitCode, closedFrame: true, hwndGone: true };
    };
    const meetingId = 'synthetic-meeting';
    const state = (seq, padOpen) => ({ v: 1, type: 'state', sessionId: runId, seq, meetingId,
      status: 'recording', clockFrozen: false, elapsedMs: 12_000, padOpen,
      telemetry: { micDb: -21, sysDb: -34, diskFreeMb: 2148 }, notes: [{ id: 'smoke-note-1', text: '合成记录', tsMs: 1000 }] });

    const helper = start(exe, placement);
    await helper.frame('ready');
    const capsule = report.windows.default = await sample(helper);
    const defaultDims = checkGeometry(capsule, helper.child.pid);
    assert(defaultDims.width >= 120 && defaultDims.height >= 35 && defaultDims.height <= 150, 'Unexpected default capsule size');
    const margin = Math.round(14 * capsule.dpi / 96);
    near(capsule.work.right - capsule.bounds.right, margin, 2, 'Default right anchor (px)');
    near(capsule.work.bottom - capsule.bounds.bottom, margin, 2, 'Default bottom anchor (px)');
    report.checks.readyAndDefaultGeometry = 'pass';

    const frame = Buffer.from(JSON.stringify(state(1, true)) + '\n');
    const split = frame.indexOf(Buffer.from('合')) + 1;
    assert(split > 0);
    await helper.write(frame.subarray(0, split));
    assert.deepEqual((await sample(helper, capsule)).bounds, capsule.bounds, 'Unterminated frame changed the helper');
    await helper.write(frame.subarray(split));
    const pad = report.windows.pad = await eventually('split UTF-8 state opened the pad', async () => {
      const s = await sample(helper, capsule);
      return (s.bounds.bottom - s.bounds.top) * 96 / s.dpi > 180 && s;
    });
    await helper.send(state(0, false)); // stale sequence must not close the pad
    await delay(200);
    assert.deepEqual((await sample(helper, capsule)).bounds, pad.bounds, 'Stale state changed the pad');
    await helper.send(state(2, false));
    report.windows.recordingCapsule = await eventually('newer state restored capsule', async () => {
      const s = await sample(helper, capsule);
      return (s.bounds.bottom - s.bounds.top) * 96 / s.dpi <= 150 && s;
    });
    report.checks.splitUtf8AndStateSequence = 'pass';

    if (uia) await verifyInteraction({ helper, capsule, sample, probe, report, state });
    else report.checks.uia = 'not run; requires --uia-disposable-vm';
    assert(!helper.frames.some(x => x.type === 'action' && x.action === 'stop'), 'Smoke dispatched a stop action');
    helper.child.stdin.end();
    await close('eof', helper, capsule);

    const saved = JSON.parse(await readFile(placement, 'utf8'));
    assert(saved.v === 1 && saved.left === false && saved.top === false && typeof saved.device === 'string' && saved.device.length > 0,
      'No saved helper anchor');
    near(saved.xDip, 14, 1, 'Saved xDip');
    near(saved.yDip, 14, 1, 'Saved yDip');
    // Seed a distinct anchor to prove restore rather than just repeating default placement.
    await writeFile(placement, JSON.stringify({ ...saved, xDip: 70, yDip: 55, left: true, top: true }));
    const restart = start(exe, placement);
    await restart.frame('ready');
    const restored = report.windows.restored = await sample(restart);
    near(restored.bounds.left - restored.work.left, 70 * restored.dpi / 96, 2, 'Restored left anchor (px)');
    near(restored.bounds.top - restored.work.top, 55 * restored.dpi / 96, 2, 'Restored top anchor (px)');
    report.checks.savedAndSeededPlacementRestore = 'pass';
    await restart.send({ type: 'quit' });
    await close('protocolQuit', restart, restored);

    const overlimit = start(exe, placement);
    await overlimit.frame('ready');
    const bounded = await sample(overlimit);
    // No terminating LF and no EOF: the byte limit itself must close the helper.
    await overlimit.write(Buffer.alloc(maxFrame + 1, 0x20));
    await close('overlimitClosesWithoutEof', overlimit, bounded);
    report.status = 'pass';
  } catch (error) {
    // Keep evidence JSON free of environment paths, window titles and synthetic draft payloads.
    console.error(`Capsule smoke failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    try {
      const children = [...active];
      await Promise.all(children.map(async child => {
        const done = once(child, 'close');
        child.kill(); // only processes launched from this run's temporary directory
        await Promise.race([done, delay(5000, undefined, { ref: false }).then(() => { throw Error('Helper cleanup timed out'); })]);
      }));
    } finally {
      await rm(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    }
  }
  report.notCovered = ['installed Desktop integration / host deduplication', 'IME composition / deliberate editor focus',
    'hardware mixed-DPI, unplug, real meetings, screenshots', 'parent-process death (EOF and explicit close only)'];
  console.log(JSON.stringify(report, null, 2));
}

async function verifyInteraction({ helper, capsule, sample, probe, report, state }) {
  const tell = (command, name, ...args) => probe(command, helper.child.pid, capsule.hwnd, name, ...args);
  const has = async name => (await tell('has-button', name)) === 'true';
  const invoke = async name => {
    const before = await probe('foreground-token');
    if (before === '0') throw Error('UIA requires an idle interactive desktop with an existing foreground window');
    await tell('invoke', name);
    await sample(helper, capsule);
    assert.equal(await probe('foreground-token'), before, 'Foreground changed during helper invoke; use an idle disposable VM');
  };
  await invoke('结束录音');
  await eventually('stop confirmation', () => has('继续录音'));
  await invoke('继续录音');
  await eventually('stop confirmation cancelled', async () => !await has('继续录音'));
  assert(!helper.frames.some(x => x.type === 'action' && x.action === 'stop'), 'Cancel emitted a stop action');

  await invoke('记手记');
  await eventually('note pad controls', () => has('保存手记'));
  const text = '隔离速记 smoke';
  const getDraft = async () => Buffer.from(await tell('get-value', '速记草稿'), 'base64').toString('utf8');
  await tell('set-value', '速记草稿', text);
  assert(await getDraft() === text, 'Synthetic draft was not applied');
  const save = async () => {
    const from = helper.frames.length;
    await invoke('保存手记');
    const action = await helper.frame('action', from);
    assert(action.action === 'note' && action.sessionId === runId && action.meetingId === state(3, false).meetingId &&
      action.text === text && typeof action.opId === 'string' && action.opId.length > 0, 'Unexpected synthetic note action');
    return action.opId;
  };
  const failed = await save();
  // A missing ACK retries the same operation ID and payload; this is helper retry, not host deduplication.
  const retry = await helper.frame('action', helper.frames.findIndex(x => x.opId === failed) + 1);
  assert.deepEqual(retry, helper.frames.find(x => x.opId === failed), 'Missing ACK retried a different operation');
  await helper.send({ type: 'ack', opId: failed, ok: false, error: 'synthetic failure' });
  // Error rendering changes helper height; waiting for it also ensures the editor left pending state.
  await eventually('error warning rendered', async () => {
    const { bounds } = await sample(helper, capsule);
    const pad = report.windows.pad.bounds;
    return bounds.bottom - bounds.top > pad.bottom - pad.top;
  });
  assert(await getDraft() === text, 'Failed ACK cleared the draft');
  const succeeded = await save();
  assert.notEqual(succeeded, failed);
  await helper.send({ type: 'ack', opId: succeeded, ok: true });
  await eventually('accepted note cleared', async () => await getDraft() === '');
  await invoke('收回到悬浮控制条');
  await eventually('return to capsule controls', () => has('收起为微球'));
  await invoke('收起为微球');
  report.windows.orb = await eventually('orb geometry', async () => {
    const s = await sample(helper, capsule);
    const { width, height } = checkGeometry(s, helper.child.pid);
    return Math.abs(width - 72) <= 2 && Math.abs(height - 72) <= 2 && s;
  });
  report.checks.uia = { status: 'pass', foregroundUnchanged: true, noStopOnCancel: true,
    noteRetriedSameOp: true, failedAckRetainedDraft: true, successfulAckClearedDraft: true, orbGeometry: true };
}

const args = process.argv.slice(2);
if (args.some(x => !['--run', '--uia-disposable-vm', '--help', '-h'].includes(x))) {
  console.error(usage);
  process.exitCode = 2;
} else if (!args.includes('--run') || args.includes('--help') || args.includes('-h')) {
  console.log(usage);
} else if (process.platform !== 'win32') {
  console.error('This smoke requires Windows and an interactive desktop. No checks ran.');
  process.exitCode = 2;
} else {
  await run(args.includes('--uia-disposable-vm'));
}
