// Host-side authority for the Microsoft Teams meeting reminder.
//
// The native sidecar (native/teams-detector.ps1) only reports a boolean sample every
// 4 s: "a Teams-owned process owns an active WASAPI capture session". It never opens
// an audio stream and never reads screen, window title, chat body or participants.
// All debounce, hysteresis, cooldown, snooze and dismissal live here so the UI cannot
// be tricked into an automatic recording: the bubble only *offers* the standard
// confirmed record('start') flow.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./native/teams-detector.ps1', import.meta.url));

export const TEAMS_DEFAULTS = Object.freeze({
  enterSamples: 2,      // 2 x 4 s = 8 s before a call is announced (capture session)
  renderSamples: 6,     // 6 x 4 s = 24 s for the lower-confidence listen-only (render) signal (avoids 12 s ringtone false positives)
  exitSamples: 3,       // 3 x 4 s = 12 s of silence before the call is considered over
  cooldownMs: 180000,   // 3 min suppression right after any recording stops
  snoozeMs: 1800000,    // 30 min "do not remind me"
  restartDelayMs: 5000,
  maxRestarts: 5,
});

function spawnDetector() {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const exe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
  });
}

export function createTeamsMonitor(options = {}) {
  const { platform = process.platform, startDetector = spawnDetector, now = () => Date.now() } = options;
  const limits = { ...TEAMS_DEFAULTS, ...(options.limits ?? {}) };
  const supported = platform === 'win32';

  let enabled = false;
  let recording = false;
  let stopped = false;
  let child = null;
  let restarts = 0;
  let fault = false;
  let lastError = '';
  let restartTimer = null;
  let activeStreak = 0;
  let activeSignal = '';
  let idleStreak = 0;
  let detected = null;
  let snoozedUntil = 0;
  let cooldownUntil = 0;
  const dismissed = [];

  function sample(active, pid, signal = 'capture') {
    if (active) {
      idleStreak = 0;
      // A capture session is much stronger evidence than render activity, so switching
      // signal resets the streak instead of letting two weak samples inherit a strong one.
      if (signal !== activeSignal) { activeStreak = 0; activeSignal = signal; }
      activeStreak += 1;
      const needed = signal === 'render' ? limits.renderSamples : limits.enterSamples;
      if (!detected && activeStreak >= needed)
        detected = { callId: randomUUID(), detectedAt: new Date(now()).toISOString(), pid: Number(pid) || 0, signal };
      return;
    }
    activeStreak = 0;
    activeSignal = '';
    idleStreak += 1;
    if (detected && idleStreak >= limits.exitSamples) {
      // The call is over: a future call gets a fresh id and a fresh prompt.
      detected = null;
      idleStreak = 0;
    }
  }

  function suppressed() {
    return !enabled || !supported || recording || !detected || now() < snoozedUntil || now() < cooldownUntil ||
      dismissed.includes(detected.callId);
  }

  function start() {
    if (!supported || !enabled || stopped || child) return;
    let spawned;
    try { spawned = startDetector(); }
    catch { return scheduleRestart(); }
    child = spawned;
    spawned.stderr?.resume?.();
    if (spawned.stdout) {
      const lines = createInterface({ input: spawned.stdout });
      lines.on('line', (line) => {
        // signal is optional so an older sidecar keeps working unchanged.
        const value = /^\s*\{\s*"active"\s*:\s*(true|false)\s*,\s*"pid"\s*:\s*(\d+)(?:\s*,\s*"signal"\s*:\s*"(capture|render)")?\s*\}\s*$/.exec(line);
        if (!value) return;
        restarts = 0;
        fault = false;
        lastError = '';
        sample(value[1] === 'true', Number(value[2]), value[3] ?? 'capture');
      });
    }
    spawned.once?.('exit', () => {
      if (child !== spawned) return;
      child = null;
      if (!enabled || stopped) return;
      detected = null;
      activeStreak = 0;
      idleStreak = 0;
      scheduleRestart();
    });
  }

  function scheduleRestart() {
    if (!supported || !enabled || stopped || restartTimer) return;
    restarts += 1;
    if (restarts > limits.maxRestarts) {
      enabled = false;
      fault = true;
      lastError = 'Teams 探测子进程连续异常退出（已重试 ' + limits.maxRestarts + ' 次），已暂停提醒。';
      return;
    }
    restartTimer = setTimeout(() => { restartTimer = null; start(); }, limits.restartDelayMs);
    restartTimer.unref?.();
  }

  function stop() {
    if (child) {
      const current = child;
      child = null;
      try { current.stdin?.end?.(); } catch { /* already gone */ }
      try { current.kill?.(); } catch { /* already gone */ }
    }
    clearTimeout(restartTimer);
    restartTimer = null;
    activeStreak = 0;
    idleStreak = 0;
    detected = null;
  }

  return {
    supported,
    setEnabled(next) {
      const value = Boolean(next);
      if (value === enabled && !fault) return;
      enabled = value;
      if (!value) {
        // An explicit off switch also drops a pending in-memory prompt immediately.
        stop();
        snoozedUntil = 0;
        cooldownUntil = 0;
        dismissed.length = 0;
        restarts = 0;
        fault = false;
        lastError = '';
        return;
      }
      restarts = 0;
      fault = false;
      lastError = '';
      start();
    },
    setRecording(next) { recording = Boolean(next); },
    noticeRecordingStopped() { cooldownUntil = now() + limits.cooldownMs; },
    status() {
      const live = detected && !suppressed();
      return {
        enabled: enabled && supported,
        supported,
        prompt: live ? { callId: detected.callId, detectedAt: detected.detectedAt } : null,
        ...(fault ? { fault: true, lastError } : {}),
      };
    },
    dismiss(payload = {}) {
      const callId = typeof payload.callId === 'string' ? payload.callId.trim() : '';
      const mode = payload.mode === 'snooze_30m' ? 'snooze_30m' : 'call';
      if (mode === 'snooze_30m') {
        snoozedUntil = now() + limits.snoozeMs;
      } else if (callId && detected && callId === detected.callId) {
        dismissed.push(callId);
        if (dismissed.length > 32) dismissed.shift();
      }
      return { ok: true, snoozedUntil: mode === 'snooze_30m' ? snoozedUntil : null };
    },
    dispose() { stopped = true; enabled = false; stop(); },
  };
}
