import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createMeetingService } from '../plugins/meeting-workspace/service.js';
import { RECORDER_MESSAGES } from '../plugins/meeting-workspace/recorder-errors.js';

function stubTeams() {
  const calls = [];
  let recording = false;
  let enabled = false;
  return {
    calls,
    setEnabled(value) { enabled = value; calls.push(['setEnabled', value]); },
    setRecording(value) { recording = value; calls.push(['setRecording', value]); },
    noticeRecordingStopped() { calls.push(['noticeRecordingStopped']); },
    status() { return { enabled, supported: true, prompt: enabled ? { callId: 'call-1', detectedAt: '2026-12-07T08:00:00.000Z' } : null }; },
    dismiss(payload) { calls.push(['dismiss', payload]); return { ok: true, snoozedUntil: payload.mode === 'snooze_30m' ? 123 : null }; },
    dispose() { calls.push(['dispose']); },
    get recording() { return recording; },
  };
}

const options = async () => ({
  asrProviders: [{ id: 'sensevoice-local', location: 'host-local' }],
  models: [],
});

test('teams_status and teams_dismiss bridge the settings switch to the reminder state machine', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-teams-'));
  const life = new AbortController();
  const teams = stubTeams();
  const service = createMeetingService({}, root, life.signal, {
    teams,
    options,
    recorder: { start: async () => {}, pause: async () => {}, resume: async () => {}, stop: async () => ({ tracks: [], elapsedMs: 0 }), elapsedMs: () => 0, health: {} },
    recover: async () => ({ tracks: [], elapsedMs: 0 }),
    transcribe: async () => '',
    generate: async () => '{}',
  });
  try {
    await service.dispatch('settings', { settings: { teamsReminder: true } });
    assert.deepEqual(teams.calls.at(-1), ['setEnabled', true]);
    assert.deepEqual(await service.dispatch('teams_status', {}), { enabled: true, supported: true, prompt: { callId: 'call-1', detectedAt: '2026-12-07T08:00:00.000Z' } });

    assert.deepEqual(await service.dispatch('teams_dismiss', { callId: 'call-1', mode: 'snooze_30m' }), { ok: true, snoozedUntil: 123 });
    assert.deepEqual(teams.calls.at(-1), ['dismiss', { callId: 'call-1', mode: 'snooze_30m' }]);
    await service.dispatch('teams_dismiss', { callId: 'call-1', mode: 'call' });
    assert.deepEqual(teams.calls.at(-1), ['dismiss', { callId: 'call-1', mode: 'call' }]);

    const invalid = await service.dispatch('teams_dismiss', { callId: '', mode: 'call' }).then(() => null, (error) => error);
    assert.match(invalid.message, /提醒标识无效/);

    await service.dispatch('settings', { settings: { teamsReminder: false } });
    assert.deepEqual(teams.calls.at(-1), ['setEnabled', false]);
    // The switch is outside policyKeys: it never raises the "policy changed" user error.
    const source = await readFile(new URL('../plugins/meeting-workspace/service.js', import.meta.url), 'utf8');
    assert.match(source, /const policyKeys = \['asrProvider','allowAudioUpload','allowTranscriptUpload','summaryProvider','summaryModel','mixTracks','glossaryText'\];/);
  } finally {
    life.abort();
    await rm(root, { recursive: true, force: true });
  }
});

test('a structured recorder failure reaches the user as recovery guidance, not a stack', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-teams-error-'));
  const life = new AbortController();
  const teams = stubTeams();
  const service = createMeetingService({}, root, life.signal, {
    teams,
    options,
    recorder: {
      start: async () => { throw Object.assign(new Error('microphone endpoint failed (HRESULT 0x80070005)'), { code: 'RECORDER_PERMISSION_DENIED' }); },
      pause: async () => {}, resume: async () => {}, stop: async () => ({ tracks: [], elapsedMs: 0 }),
      elapsedMs: () => 0, health: {},
    },
    recover: async () => ({ tracks: [], elapsedMs: 0 }),
    transcribe: async () => '',
    generate: async () => '{}',
  });
  try {
    await assert.rejects(service.dispatch('record', { action: 'start', confirmed: true }));
    const [row] = await service.dispatch('list', {});
    assert.equal(row.status, 'failed');
    assert.equal(row.error, RECORDER_MESSAGES.RECORDER_PERMISSION_DENIED);
    assert.ok(!row.error.includes('HRESULT'));
  } finally {
    life.abort();
    await rm(root, { recursive: true, force: true });
  }
});

test('degraded-track warnings and live RMS reach the meeting row and detail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-teams-health-'));
  const life = new AbortController();
  const service = createMeetingService({}, root, life.signal, {
    teams: stubTeams(),
    options,
    recorder: {
      start: async () => {}, pause: async () => {}, resume: async () => {},
      stop: async () => ({ tracks: [], elapsedMs: 0 }),
      elapsedMs: () => 4200,
      health: {
        state: 'healthy',
        warnings: [
          { code: 'RECORDER_DEVICE_DEGRADED', message: RECORDER_MESSAGES.RECORDER_DEVICE_DEGRADED },
          { code: 'RECORDER_NO_DEVICE_NOTIFICATIONS', message: RECORDER_MESSAGES.RECORDER_NO_DEVICE_NOTIFICATIONS },
        ],
        telemetry: { micRms: 0.031, sysRms: 0.002, riffPct: 1.2, diskFreeMb: 42000 },
      },
    },
    recover: async () => ({ tracks: [], elapsedMs: 0 }),
    transcribe: async () => '',
    generate: async () => '{}',
  });
  try {
    const { id } = await service.dispatch('record', { action: 'start', confirmed: true });
    const [row] = await service.dispatch('list', {});
    assert.equal(row.warning, RECORDER_MESSAGES.RECORDER_DEVICE_DEGRADED, 'only user-actionable warnings reach the row');
    assert.equal(row.recordingHealth, 'degraded');
    const detail = await service.dispatch('get', { id });
    assert.equal(detail.recordingTelemetry.micRms, 0.031);
    assert.equal(detail.recordingTelemetry.diskFreeMb, 42000);
  } finally {
    life.abort();
    await rm(root, { recursive: true, force: true });
  }
});

test('client overlay and bundle manifest carry the Teams reminder contract', async () => {
  const client = await readFile(new URL('../plugins/meeting-workspace/client.js', import.meta.url), 'utf8');
  assert.match(client, /'data-teams-prompt': teamsPrompt\.callId/, 'bubble must expose the call id for E2E');
  assert.match(client, /'data-teams-action': 'start'/, 'bubble must expose the confirm-gated start action');
  assert.match(client, /startFromTeams\(\) \{\s*\/\/[^\n]*\n\s*publish\(\{ teamsPrompt: null \}\);\s*return this\.act\('start'\);/, 'start must reuse the standard act(start) consent modal');
  assert.match(client, /call\(ctx, 'teams_status', \{\}, read\.signal\)/, 'poll must query teams_status without affecting recording state');
  assert.match(client, /recordingTelemetry: detail\.recordingTelemetry \?\? null/, 'live recording must carry the sidecar telemetry');
  assert.match(client, /'data-level': Number\.isFinite\(level\)/, 'vol meter must expose the measured level');
  assert.match(client, /\.mw-vol-meter\.is-metered i\.is-on\{opacity:1;height:12px\}/, 'metered bars must render the measured level');
  assert.ok(!/teamsPrompt[^}]*confirmAction: 'start'/.test(client), 'the bulletin must never bypass the modal');

  const pkg = JSON.parse(await readFile(new URL('../plugins/meeting-workspace/package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.includes('teams-monitor.js'));
  assert.ok(pkg.files.includes('recorder-errors.js'));
  assert.ok(pkg.files.includes('native'), 'native detector sources must ship in the bundle');

  const index = await readFile(new URL('../plugins/meeting-workspace/index.js', import.meta.url), 'utf8');
  assert.match(index, /'teams_status','teams_dismiss'/);
});
