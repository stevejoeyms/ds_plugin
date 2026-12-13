import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { createRecorder } from '../recorder.js';
import { RECORDER_MESSAGES, USER_WARNING_CODES } from '../recorder-errors.js';

// The system track used to look healthy as long as *any* packet arrived, so an endpoint that
// only ever delivered silent packets (wrong device, RAW/EXCLUSIVE contention) stayed green.
// These tests pin the four mutually exclusive states the native watchdog now reports.
function fakeChild(respond) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => child.emit('close', null, 'SIGTERM');
  const output = (line) => child.stdout.write(line + '\n');
  child.stdin = new Writable({ write(chunk, _encoding, done) { respond(String(chunk).trim(), output, child); done(); } });
  return { child, output };
}

// createRecorder needs a directory before start(); only the event mapping is under test.
const directory = process.cwd();

async function start(t, respond) {
  const { child, output } = fakeChild(respond);
  const recorder = createRecorder({ spawnSidecar: () => child, now: () => 0 });
  await recorder.start(directory).catch(() => {});
  return { recorder, child, output };
}

test('a silent-only endpoint raises RECORDER_SYSTEM_SILENT instead of looking healthy', async (t) => {
  const { recorder } = await start(t, (command, emit) => {
    if (command !== 'start') return;
    emit('telemetry {"ms":0,"micRms":0.0200,"sysRms":0.0000,"micState":"ok","sysState":"ok","sysSessionCount":1,"sysSilentOnly":true}');
    emit('warn RECORDER_SYSTEM_SILENT system playback endpoint only delivered silent packets for 20 seconds');
    emit('event {"type":"system-silent","track":"system"}');
    emit('recording 0');
  });
  const codes = recorder.health.warnings.map((item) => item.code);
  assert.ok(codes.includes('RECORDER_SYSTEM_SILENT'));
  // The event and the warn line must not double-report the same problem.
  assert.equal(codes.filter((code) => code === 'RECORDER_SYSTEM_SILENT').length, 1);
  const warning = recorder.health.warnings.find((item) => item.code === 'RECORDER_SYSTEM_SILENT');
  assert.equal(warning.message, RECORDER_MESSAGES.RECORDER_SYSTEM_SILENT);
});

test('an endpoint that never delivers data raises RECORDER_SYSTEM_NO_PACKETS, not SYSTEM_SILENT', async (t) => {
  const { recorder } = await start(t, (command, emit) => {
    if (command !== 'start') return;
    emit('warn RECORDER_SYSTEM_NO_PACKETS system playback track received no data for 20 seconds');
    emit('event {"type":"system-no-packets","track":"system"}');
    emit('recording 0');
  });
  const codes = recorder.health.warnings.map((item) => item.code);
  assert.ok(codes.includes('RECORDER_SYSTEM_NO_PACKETS'));
  assert.ok(!codes.includes('RECORDER_SYSTEM_SILENT'), 'the two states must stay distinguishable');
});

test('an endpoint with no audio session surfaces RECORDER_SYSTEM_ENDPOINT_UNUSED', async (t) => {
  const { recorder } = await start(t, (command, emit) => {
    if (command !== 'start') return;
    emit('telemetry {"ms":0,"micRms":0.0200,"sysRms":0.0000,"micState":"ok","sysState":"ok","sysSessionCount":0}');
    emit('event {"type":"endpoint-unused","track":"system"}');
    emit('recording 0');
  });
  const codes = recorder.health.warnings.map((item) => item.code);
  assert.ok(codes.includes('RECORDER_SYSTEM_ENDPOINT_UNUSED'));
});

test('new system-audio codes are user-facing with actionable copy', () => {
  for (const code of ['RECORDER_SYSTEM_NO_PACKETS', 'RECORDER_SYSTEM_ENDPOINT_UNUSED', 'RECORDER_TONE_ENDPOINT_MISMATCH']) {
    assert.ok(USER_WARNING_CODES.includes(code), code + ' must be a user warning');
    assert.equal(typeof RECORDER_MESSAGES[code], 'string');
    assert.ok(RECORDER_MESSAGES[code].length > 10, code + ' needs actionable copy');
  }
});

// --- Process-loopback policy integration tests ---

import { deviceEnv } from '../recorder.js';

test('deviceEnv passes process policy and optional PID override', () => {
  const env = deviceEnv({ systemPolicy: 'process', processPid: 1234 });
  assert.equal(env.MEETING_RECORDER_SYSTEM_POLICY, 'process');
  assert.equal(env.MEETING_RECORDER_PROCESS_PID, '1234');
});

test('deviceEnv omits PID when not provided in process mode', () => {
  const env = deviceEnv({ systemPolicy: 'process' });
  assert.equal(env.MEETING_RECORDER_SYSTEM_POLICY, 'process');
  assert.equal(env.MEETING_RECORDER_PROCESS_PID, undefined);
});

test('deviceEnv ignores invalid PID values', () => {
  for (const pid of [0, -1, NaN, 'abc', null]) {
    const env = deviceEnv({ systemPolicy: 'process', processPid: pid });
    assert.equal(env.MEETING_RECORDER_PROCESS_PID, undefined, 'PID=' + pid);
  }
});

test('deviceEnv still handles default and auto-comm unchanged', () => {
  assert.equal(deviceEnv({}).MEETING_RECORDER_SYSTEM_POLICY, undefined);
  assert.equal(deviceEnv({ systemPolicy: 'auto-comm' }).MEETING_RECORDER_SYSTEM_POLICY, 'auto-comm');
  assert.equal(deviceEnv({ systemPolicy: 'default' }).MEETING_RECORDER_SYSTEM_POLICY, undefined);
});

test('process mode telemetry with sysSessionCount=0 does not trigger ENDPOINT_UNUSED', async (t) => {
  // In process mode, session count is always 0 but packets flow — must NOT warn.
  const { recorder } = await start(t, (command, emit) => {
    if (command !== 'start') return;
    emit('telemetry {"ms":0,"micRms":0.02,"sysRms":0.21,"micState":"ok","sysState":"ok","sysSessionCount":0,"sysSilentOnly":false}');
    emit('recording 0');
  });
  const codes = recorder.health.warnings.map(w => w.code);
  assert.ok(!codes.includes('RECORDER_SYSTEM_ENDPOINT_UNUSED'),
    'process mode with flowing packets must not trigger endpoint-unused warning');
});


test('disk auto-pause has distinct warning code and non-actionable clock skew stays out of user warnings', () => {
  assert.ok(USER_WARNING_CODES.includes('RECORDER_DISK_AUTO_PAUSED'));
  assert.ok(!USER_WARNING_CODES.includes('RECORDER_TIMESTAMP_SKEW'));
  assert.ok(!USER_WARNING_CODES.includes('RECORDER_TIMESTAMP_DRIFT'));
  assert.ok(RECORDER_MESSAGES.RECORDER_DISK_AUTO_PAUSED.includes('已自动暂停'));
  assert.ok(!RECORDER_MESSAGES.RECORDER_RIFF_LIMIT.includes('已自动封存'));
});
