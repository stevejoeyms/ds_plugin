import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { Readable } from 'node:stream';

import { assessCaptureEnvironment, shouldWarnVdiHdxBypass } from '../vdi-environment.js';
import { probeBridgeAvailability, createBridgeSession } from '../endpoint-bridge.js';
import { reconcileEndpointTrack } from '../recording-reconcile.js';
import { createRecorder } from '../recorder.js';
import { createMeetingService } from '../service.js';

function makeWavBuffer({ sampleRate = 16000, channels = 1, bitsPerSample = 16, durationMs = 1000 } = {}) {
  const frames = Math.round((sampleRate * durationMs) / 1000);
  const blockAlign = (channels * bitsPerSample) >> 3;
  const dataSize = frames * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function fakeSidecarFactory() {
  return (dir) => {
    const child = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stdin = new PassThrough();
    child.stdout = stdout;
    child.stderr = stderr;
    child.stdin = stdin;
    child.kill = () => { child.emit('close', 0, null); };

    stdin.setEncoding('utf8');
    let buf = '';
    stdin.on('data', chunk => {
      buf += chunk;
      for (const line of buf.split(/\r?\n/)) {
        if (!line) continue;
        if (line === 'start') {
          void (async () => {
            await fs.writeFile(path.join(dir, 'microphone.wav'), makeWavBuffer({ durationMs: 1000 }));
            await fs.writeFile(path.join(dir, 'system-playback.wav'), makeWavBuffer({ durationMs: 1000 }));
            await fs.writeFile(path.join(dir, 'recorder-checkpoint.json'), JSON.stringify({
              version: 1,
              status: 'recording',
              elapsedMs: 1000,
              timeline: { clock: 'wasapi-qpc', segments: [{ startMs: 0, endMs: 1000 }] },
              tracks: [
                { id: 'mic', file: 'microphone.wav', sampleRate: 16000, channels: 1, bitsPerSample: 16, encoding: 'pcm', frames: 16000, capturedFrames: 16000, paddingFrames: 0, silentFrames: 0 },
                { id: 'system', file: 'system-playback.wav', sampleRate: 16000, channels: 1, bitsPerSample: 16, encoding: 'pcm', frames: 16000, capturedFrames: 16000, paddingFrames: 0, silentFrames: 0 },
              ],
            }));
            stdout.write('telemetry {"ms":1000,"micRms":0.2,"sysRms":0,"sysSilentMs":22000,"sysNonSilentPackets":0}\n');
            stdout.write('recording 0\n');
          })();
        } else if (line === 'stop') {
          void (async () => {
            const cp = JSON.parse(await fs.readFile(path.join(dir, 'recorder-checkpoint.json'), 'utf8'));
            cp.status = 'stopped';
            await fs.writeFile(path.join(dir, 'recorder-checkpoint.json'), JSON.stringify(cp));
            stdout.write('stopped 1000\n');
            stdout.end();
            setImmediate(() => child.emit('close', 0, null));
          })();
        }
      }
      buf = '';
    });
    return child;
  };
}

test('vdi-environment distinguishes ordinary PC from corroborated Citrix HDX bypass', () => {
  const normal = assessCaptureEnvironment(
    { citrixAudioDriver: false, teamsCitrixModule: false, citrixSession: false },
    { sysSilentDurationMs: 25000, sysNonSilentPackets: 0, micActive: true, bridgeHealthy: false }
  );
  assert.equal(normal.vdiProvider, 'none');
  assert.equal(shouldWarnVdiHdxBypass(normal, { sysSilentDurationMs: 25000, sysNonSilentPackets: 0, micActive: true }), false);

  const vdi = assessCaptureEnvironment(
    { citrixAudioDriver: true, teamsCitrixModule: true, citrixSession: true },
    { sysSilentDurationMs: 25000, sysNonSilentPackets: 0, micActive: true, bridgeHealthy: false }
  );
  assert.equal(vdi.vdiProvider, 'citrix');
  assert.equal(vdi.bypassAssessment, 'corroborated');
  assert.equal(shouldWarnVdiHdxBypass(vdi, { sysSilentDurationMs: 25000, sysNonSilentPackets: 0, micActive: true }), true);
  assert.equal(shouldWarnVdiHdxBypass(vdi, { sysSilentDurationMs: 25000, sysNonSilentPackets: 0, micActive: true, bridgeHealthy: true }), false);
});

test('endpoint-bridge probes availability, sends idempotent commands, and rejects stale heartbeats', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-bridge-'));
  try {
    const missing = await probeBridgeAvailability(root);
    assert.equal(missing.available, false);

    await fs.writeFile(path.join(root, 'availability.json'), JSON.stringify({
      version: 1,
      endpointName: 'Laptop-Jabra',
      updatedAtUtc: new Date().toISOString(),
    }));
    const ok = await probeBridgeAvailability(root);
    assert.equal(ok.available, true);
    assert.equal(ok.endpointName, 'Laptop-Jabra');

    const session = createBridgeSession({ root, sessionId: 'meet-1', generation: 1, staleMs: 5000 });
    await session.init();
    const acksDir = path.join(root, 'sessions', 'meet-1', 'acknowledgments');
    setTimeout(() => {
      void fs.writeFile(path.join(acksDir, '000001.json'), JSON.stringify({
        sessionId: 'meet-1', generation: 1, sequence: 1, operation: 'start',
      }));
    }, 30);
    const ack = await session.sendCommand('start', { ackTimeoutMs: 2000, pollMs: 20 });
    assert.equal(ack.sequence, 1);

    await fs.writeFile(path.join(root, 'sessions', 'meet-1', 'heartbeat.json'), JSON.stringify({
      sessionId: 'meet-1', generation: 1, sequence: 1, sysRms: 0.42, sysSilentMs: 0, diskFreeMb: 5000,
      updatedAtUtc: new Date().toISOString(),
    }));
    const hb = await session.readHeartbeat();
    assert.equal(hb.stale, false);
    assert.equal(hb.sysRms, 0.42);

    await fs.writeFile(path.join(root, 'sessions', 'meet-1', 'heartbeat.json'), JSON.stringify({
      sessionId: 'meet-1', generation: 1, sequence: 2, sysRms: 0.9,
      updatedAtUtc: new Date(Date.now() - 20000).toISOString(),
    }));
    const staleHb = await session.readHeartbeat();
    assert.equal(staleHb.stale, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('reconcileEndpointTrack validates WAV, publishes bridge-session.json, and flags large drift', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-reconcile-'));
  try {
    const src = path.join(dir, 'remote.wav');
    const wavBuf = makeWavBuffer({ durationMs: 1000 });
    await fs.writeFile(src, wavBuf);
    const sha = createHash('sha256').update(wavBuf).digest('hex');

    const out = await reconcileEndpointTrack({
      meetingDir: dir,
      sourceWavPath: src,
      sessionId: 's1',
      expectedElapsedMs: 3000,
      expectedSha256: sha,
    });
    assert.equal(out.manifest.syncQuality, 'degraded');
    assert.deepEqual(out.warnings, ['RECORDER_BRIDGE_SYNC_DEGRADED']);
    const published = await fs.stat(path.join(dir, 'endpoint-system.wav'));
    assert.equal(published.size, wavBuf.length);

    const truncated = path.join(dir, 'truncated.wav');
    await fs.writeFile(truncated, wavBuf.subarray(0, 100));
    await assert.rejects(() => reconcileEndpointTrack({
      meetingDir: dir,
      sourceWavPath: truncated,
      sessionId: 's2',
      expectedElapsedMs: 1000,
    }));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('composite recorder rejects required unavailable bridge and warns RECORDER_VDI_HDX_BYPASS when unbridged', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-rec-'));
  try {
    const reqRec = createRecorder({
      spawnSidecar: fakeSidecarFactory(),
      inspectEnvironment: async () => assessCaptureEnvironment({ citrixAudioDriver: true, teamsCitrixModule: true, citrixSession: true }),
      bridgeProbe: async () => ({ available: false }),
    });
    await assert.rejects(
      () => reqRec.start(dir, { endpointBridge: { mode: 'required', root: 'Z:\\missing' } }),
      err => err.code === 'RECORDER_BRIDGE_UNAVAILABLE'
    );

    const vdiRec = createRecorder({
      spawnSidecar: fakeSidecarFactory(),
      inspectEnvironment: async () => assessCaptureEnvironment({ citrixAudioDriver: true, teamsCitrixModule: true, citrixSession: true }),
    });
    await vdiRec.start(dir, { endpointBridge: { mode: 'auto', root: '' } });
    await new Promise(r => setTimeout(r, 80));
    const h = vdiRec.health;
    assert.ok(h.warnings.some(w => w.code === 'RECORDER_VDI_HDX_BYPASS'));
    await vdiRec.stop();

    const bridgeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-rec-bridge-'));
    const recDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-rec-out-'));
    try {
      await fs.writeFile(path.join(bridgeRoot, 'availability.json'), JSON.stringify({
        version: 1, endpointName: 'Jabra-Local', updatedAtUtc: new Date().toISOString(),
      }));
      const bridgedRec = createRecorder({
        spawnSidecar: fakeSidecarFactory(),
        inspectEnvironment: async () => assessCaptureEnvironment({ citrixAudioDriver: true, teamsCitrixModule: true, citrixSession: true }),
      });
      const sessionId = path.basename(recDir);
      const sessDir = path.join(bridgeRoot, 'sessions', sessionId);
      const ackDir = path.join(sessDir, 'acknowledgments');
      const remoteWav = makeWavBuffer({ durationMs: 1000 });
      const sha = createHash('sha256').update(remoteWav).digest('hex');
      const responder = setInterval(() => {
        void (async () => {
          const cmdDir = path.join(sessDir, 'commands');
          const files = await fs.readdir(cmdDir).catch(() => []);
          for (const f of files) {
            if (!f.endsWith('.json')) continue;
            const seqTag = f.split('-')[0];
            const ackPath = path.join(ackDir, `${seqTag}.json`);
            try { await fs.stat(ackPath); continue; } catch {}
            const cmd = JSON.parse(await fs.readFile(path.join(cmdDir, f), 'utf8'));
            if (cmd.operation === 'stop') {
              await fs.writeFile(path.join(sessDir, 'system-playback.wav'), remoteWav);
              await fs.writeFile(path.join(sessDir, 'result.json'), JSON.stringify({
                version: 1, sessionId, generation: 1, sha256: sha,
              }));
            }
            await fs.writeFile(ackPath, JSON.stringify({
              sessionId, generation: 1, sequence: cmd.sequence, operation: cmd.operation,
            }));
          }
        })();
      }, 25);
      try {
        await bridgedRec.start(recDir, { endpointBridge: { mode: 'required', root: bridgeRoot } });
        const stopped = await bridgedRec.stop();
        assert.ok(stopped.tracks.some(t => t.id === 'system'));
        const bridgeManifest = JSON.parse(await fs.readFile(path.join(recDir, 'bridge-session.json'), 'utf8'));
        assert.equal(bridgeManifest.systemCaptureSource, 'endpoint');
      } finally {
        clearInterval(responder);
      }
    } finally {
      await fs.rm(bridgeRoot, { recursive: true, force: true });
      await fs.rm(recDir, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('service attachSystemAudio attaches external WAV, invalidates transcript, and re-queues ASR', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-svc-'));
  const life = new AbortController();
  let transcribeCalls = 0;
  try {
    const svc = createMeetingService({}, root, life.signal, {
      options: async () => ({ asrProviders: [{ id: 'sensevoice-local' }], summaryProviders: [] }),
      transcribe: async () => { transcribeCalls += 1; return { transcript: `测试转写-${transcribeCalls}`, segments: [] }; },
      generate: async () => ({ artifact: null }),
    });
    await svc.startup;

    const wav1 = makeWavBuffer({ durationMs: 500 });
    const imp = await svc.importFile(new Request('http://local/import', {
      method: 'POST',
      headers: { 'x-meeting-name': 'mic-only.wav', 'content-length': String(wav1.length) },
      body: Readable.toWeb(Readable.from(wav1)),
      duplex: 'half',
    }));
    for (let i = 0; i < 40; i++) {
      const cur = await svc.dispatch('get', { id: imp.id });
      if (cur.status === 'ready') break;
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(transcribeCalls, 1);

    const wav2 = makeWavBuffer({ durationMs: 800 });
    const res = await svc.attachSystemAudio(new Request('http://local/attach', {
      method: 'POST',
      headers: { 'x-meeting-id': imp.id, 'x-meeting-name': 'teams-local.wav', 'content-length': String(wav2.length) },
      body: Readable.toWeb(Readable.from(wav2)),
      duplex: 'half',
    }));
    assert.equal(res.id, imp.id);
    assert.equal(res.track, 'system');

    for (let i = 0; i < 40; i++) {
      const cur = await svc.dispatch('get', { id: imp.id });
      if (cur.status === 'ready' && cur.transcript === '测试转写-2') break;
      await new Promise(r => setTimeout(r, 20));
    }
    const got = await svc.dispatch('get', { id: imp.id });
    assert.ok(got.tracks.some(t => t.id === 'system'));
    assert.equal(transcribeCalls, 2);
  } finally {
    life.abort();
    await fs.rm(root, { recursive: true, force: true });
  }
});
