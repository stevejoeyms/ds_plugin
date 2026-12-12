import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { createTeamsMonitor } from '../teams-monitor.js';

function fakeDetector() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({ write(_chunk, _encoding, done) { done(); } });
  child.killed = 0;
  child.kill = () => { child.killed += 1; child.emit('exit', 0); };
  child.sample = (active, pid = 4242, signal) => child.stdout.write(JSON.stringify({ active, pid, ...(signal ? { signal } : {}) }) + '\n');
  return child;
}

async function tick() { await new Promise((resolve) => setImmediate(resolve)); }

async function harness(options = {}) {
  const clock = { value: Date.parse('2026-12-07T08:00:00Z') };
  const detector = fakeDetector();
  const monitor = createTeamsMonitor({ platform: 'win32', startDetector: () => detector, now: () => clock.value, ...options });
  monitor.setEnabled(true);
  await tick();
  return { monitor, detector, clock };
}

test('announces a call only after two consecutive active samples', async () => {
  const { monitor, detector } = await harness();
  assert.equal(monitor.status().prompt, null);
  detector.sample(true); await tick();
  assert.equal(monitor.status().prompt, null);
  detector.sample(true); await tick();
  const prompt = monitor.status().prompt;
  assert.match(prompt.callId, /^[0-9a-f-]{36}$/);
  assert.equal(monitor.status().supported, true);
  assert.equal(monitor.status().enabled, true);
  monitor.dispose();
});

test('keeps the prompt through a short gap and clears it after three quiet samples', async () => {
  const { monitor, detector } = await harness();
  detector.sample(true); await tick();
  detector.sample(true); await tick();
  const first = monitor.status().prompt;
  assert.ok(first);
  detector.sample(false); await tick();
  detector.sample(false); await tick();
  assert.deepEqual(monitor.status().prompt, first, 'two quiet samples are within the exit hysteresis');
  detector.sample(false); await tick();
  assert.equal(monitor.status().prompt, null);
  // A later call gets a brand new id, so a previous dismissal cannot leak into it.
  detector.sample(true); await tick();
  detector.sample(true); await tick();
  assert.notEqual(monitor.status().prompt.callId, first.callId);
  monitor.dispose();
});

test('the listen-only render signal needs six samples (24s) to avoid 12s ringtone false positives', async () => {
  const { monitor, detector } = await harness();
  for (let i = 0; i < 5; i++) {
    detector.sample(true, 9, 'render'); await tick();
  }
  assert.equal(monitor.status().prompt, null, 'render activity is weaker evidence and debounces for 24s');
  detector.sample(true, 9, 'render'); await tick();
  assert.ok(monitor.status().prompt);
  monitor.dispose();
});

test('recording, dismissal, snooze and post-stop cooldown all suppress the bubble', async () => {
  const { monitor, detector, clock } = await harness();
  detector.sample(true); await tick();
  detector.sample(true); await tick();
  const callId = monitor.status().prompt.callId;

  monitor.setRecording(true);
  assert.equal(monitor.status().prompt, null, 'never prompt while a recording is active');
  monitor.setRecording(false);
  assert.ok(monitor.status().prompt);

  assert.deepEqual(monitor.dismiss({ callId, mode: 'call' }), { ok: true, snoozedUntil: null });
  assert.equal(monitor.status().prompt, null);
  monitor.dismiss({ callId: 'other', mode: 'call' });
  assert.equal(monitor.status().prompt, null, 'the active call stays dismissed');

  const snoozed = monitor.dismiss({ callId, mode: 'snooze_30m' });
  assert.equal(snoozed.ok, true);
  assert.equal(snoozed.snoozedUntil, clock.value + 1800000);
  clock.value += 1799999;
  assert.equal(monitor.status().prompt, null);
  clock.value += 2;
  assert.equal(monitor.status().prompt, null, 'a dismissed call is still dismissed after the snooze');

  // A fresh call is announced, then muted for three minutes right after a stop.
  detector.sample(false); await tick();
  detector.sample(false); await tick();
  detector.sample(false); await tick();
  detector.sample(true); await tick();
  detector.sample(true); await tick();
  assert.ok(monitor.status().prompt);
  monitor.noticeRecordingStopped();
  assert.equal(monitor.status().prompt, null);
  clock.value += 180000;
  assert.ok(monitor.status().prompt);
  monitor.dispose();
});

test('turning the setting off stops the sidecar and drops the in-memory prompt', async () => {
  const { monitor, detector } = await harness();
  detector.sample(true); await tick();
  detector.sample(true); await tick();
  assert.ok(monitor.status().prompt);
  monitor.setEnabled(false);
  assert.equal(monitor.status().prompt, null);
  assert.equal(monitor.status().enabled, false);
  assert.equal(detector.killed, 1);
  assert.equal(monitor.status().supported, true);
});

test('a crashed sidecar is restarted while the switch stays on', async () => {
  const { monitor, detector } = await harness();
  detector.sample(true); await tick();
  detector.sample(true); await tick();
  assert.ok(monitor.status().prompt);
  detector.emit('exit', 1);
  await tick();
  assert.equal(monitor.status().prompt, null, 'the prompt is dropped with the dead detector');
  assert.equal(monitor.status().enabled, true);
  monitor.dispose();
});

test('non-Windows hosts report unsupported and never spawn a detector', () => {
  let spawned = 0;
  const monitor = createTeamsMonitor({ platform: 'darwin', startDetector: () => { spawned += 1; return fakeDetector(); }, now: () => 0 });
  monitor.setEnabled(true);
  assert.deepEqual(monitor.status(), { enabled: false, supported: false, prompt: null });
  assert.equal(spawned, 0);
  monitor.dispose();
});

test('exceeding maxRestarts exposes fault and lastError until re-enabled', async () => {
  const detectors = [];
  const monitor = createTeamsMonitor({
    platform: 'win32',
    limits: { maxRestarts: 2, restartDelayMs: 5 },
    startDetector: () => { const d = fakeDetector(); detectors.push(d); return d; },
    now: () => 0,
  });
  monitor.setEnabled(true);
  for (let i = 0; i < 3; i++) {
    detectors.at(-1).emit('exit', 1);
    await new Promise(r => setTimeout(r, 15));
  }
  const st = monitor.status();
  assert.equal(st.enabled, false);
  assert.equal(st.fault, true);
  assert.match(st.lastError, /暂停提醒/);
  monitor.setEnabled(false);
  assert.equal(monitor.status().fault, undefined);
  monitor.setEnabled(true);
  assert.equal(monitor.status().enabled, true);
  assert.equal(monitor.status().fault, undefined);
  // Full retry budget is restored after re-enable
  detectors.at(-1).emit('exit', 1);
  await new Promise(r => setTimeout(r, 15));
  assert.equal(monitor.status().enabled, true);
  assert.equal(monitor.status().fault, undefined);
  monitor.dispose();
});
