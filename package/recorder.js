import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { recorderMessage } from './recorder-errors.js';
import { assessCaptureEnvironment, shouldWarnVdiHdxBypass, inspectVdiEnvironment } from './vdi-environment.js';
import { probeBridgeAvailability, createBridgeSession } from './endpoint-bridge.js';
import { reconcileEndpointTrack } from './recording-reconcile.js';

const script = fileURLToPath(new URL('./native/recorder.ps1', import.meta.url));
const checkpointName = 'recorder-checkpoint.json';
const descriptors = [
  { id: 'mic', file: 'microphone.wav', label: '麦克风' },
  { id: 'system', file: 'system-playback.wav', label: '系统声音' },
];

function recorderError(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code });
}

async function regularFile(file) {
  const info = await fs.lstat(file);
  if (!info.isFile()) throw new Error('Expected a regular recorder file: ' + path.basename(file));
  return info;
}

async function readCheckpoint(directory) {
  const manifestPath = path.join(directory, checkpointName);
  const info = await regularFile(manifestPath);
  if (info.size > 8 * 1024 * 1024) throw new Error('Oversized recorder checkpoint');
  const checkpoint = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  if (checkpoint.version !== 1 || !['starting', 'recording', 'paused', 'stopped'].includes(checkpoint.status) ||
      !Number.isFinite(checkpoint.elapsedMs) || checkpoint.elapsedMs < 0 || checkpoint.tracks?.length !== 2 ||
      checkpoint.timeline?.clock !== 'wasapi-qpc' || !Array.isArray(checkpoint.timeline.segments)) {
    throw new Error('Invalid recorder checkpoint');
  }
  return { manifestPath, checkpoint };
}

async function waveLayout(handle, info, meta, finalized) {
  const header = Buffer.alloc(Math.min(128, info.size));
  const { bytesRead } = await handle.read(header, 0, header.length, 0);
  const id = (offset) => header.toString('ascii', offset, offset + 4);
  if (bytesRead < 44 || id(0) !== 'RIFF' || id(8) !== 'WAVE' || id(12) !== 'fmt ') {
    throw new Error('Invalid capture WAV header');
  }
  const fmtSize = header.readUInt32LE(16);
  const tag = header.readUInt16LE(20);
  const channels = header.readUInt16LE(22), sampleRate = header.readUInt32LE(24);
  const align = header.readUInt16LE(32), bits = header.readUInt16LE(34);
  const float = tag === 3 || (tag === 0xfffe && fmtSize >= 40 && header.readUInt32LE(44) === 3);
  const pcm = tag === 1 || (tag === 0xfffe && fmtSize >= 40 && header.readUInt32LE(44) === 1);
  if ((!float && !pcm) || (float ? 'ieee-float' : 'pcm') !== meta.encoding || fmtSize < 16 ||
      channels !== meta.channels || sampleRate !== meta.sampleRate || bits !== meta.bitsPerSample ||
      channels < 1 || sampleRate < 1 || bits < 8 || align !== channels * bits / 8 || align < 1) {
    throw new Error('WAV format does not match the recorder checkpoint');
  }
  let dataOffset = 20 + fmtSize + (fmtSize % 2);
  let factOffset = null;
  if (tag !== 1) {
    if (dataOffset + 12 > bytesRead || id(dataOffset) !== 'fact' || header.readUInt32LE(dataOffset + 4) !== 4) {
      throw new Error('Invalid capture WAV fact chunk');
    }
    factOffset = dataOffset + 8;
    dataOffset += 12;
  }
  if (dataOffset + 8 > bytesRead || id(dataOffset) !== 'data') throw new Error('Missing WAV data chunk');
  const dataSize = meta.frames * align;
  const frameEnd = dataOffset + 8 + dataSize;
  const length = frameEnd + (dataSize % 2);
  if (!Number.isSafeInteger(dataSize) || length - 8 > 0xffffffff || info.size < frameEnd) {
    throw new Error('WAV is shorter than the committed checkpoint or exceeds RIFF');
  }
  if (finalized && (info.size !== length || header.readUInt32LE(4) !== length - 8 ||
      header.readUInt32LE(dataOffset + 4) !== dataSize ||
      (factOffset !== null && header.readUInt32LE(factOffset) !== meta.frames))) {
    throw new Error('Finalized WAV does not match the recorder checkpoint');
  }
  return { factOffset, dataSizeOffset: dataOffset + 4, dataSize, frameEnd, length };
}

async function inspectTrack(directory, descriptor, meta, elapsedMs) {
  if (!meta || meta.id !== descriptor.id || meta.file !== descriptor.file ||
      !Number.isSafeInteger(meta.frames) || meta.frames < 1 ||
      !Number.isSafeInteger(meta.capturedFrames) || meta.capturedFrames < 0 || meta.capturedFrames > meta.frames ||
      !Number.isSafeInteger(meta.paddingFrames) || meta.paddingFrames !== meta.frames - meta.capturedFrames ||
      !Number.isSafeInteger(meta.silentFrames) || meta.silentFrames < 0 || meta.silentFrames > meta.capturedFrames ||
      Math.abs(meta.frames - elapsedMs * meta.sampleRate / 1000) > 0.501) {
    throw new Error('Invalid checkpoint track: ' + descriptor.id);
  }
  const final = path.join(directory, descriptor.file);
  const partial = final + '.partial';
  let info, finalized = true;
  try { info = await regularFile(final); }
  catch (err) {
    if (err.code !== 'ENOENT') throw err;
    info = await regularFile(partial);
    finalized = false;
  }
  const handle = await fs.open(finalized ? final : partial, 'r');
  try {
    return { final, partial, finalized, layout: await waveLayout(handle, info, meta, finalized), meta };
  } finally { await handle.close(); }
}

async function publishTrack(track) {
  if (track.finalized) return;
  const { factOffset, dataSizeOffset, dataSize, frameEnd, length } = track.layout;
  const handle = await fs.open(track.partial, 'r+');
  try {
    await handle.truncate(length);
    if (frameEnd !== length) await handle.write(Buffer.alloc(1), 0, 1, frameEnd);
    const word = Buffer.alloc(4);
    async function write32(position, value) {
      word.writeUInt32LE(value);
      const { bytesWritten } = await handle.write(word, 0, word.length, position);
      if (bytesWritten !== word.length) throw new Error('Short write while repairing WAV header');
    }
    await write32(4, length - 8);
    await write32(dataSizeOffset, dataSize);
    if (factOffset !== null) await write32(factOffset, track.meta.frames);
    await handle.sync();
  } finally { await handle.close(); }
  await fs.rename(track.partial, track.final);
}

// File-only; never opens devices. Call only after the owner is gone. On Windows the
// sidecar also holds exclusive handles on both .partial files while it is alive.
async function finalizeRecording(dir, { sidecarFailure } = {}) {
  const directory = await fs.realpath(path.resolve(dir));
  const { manifestPath, checkpoint } = await readCheckpoint(directory);
  const diagnostics = sidecarFailure ? [sidecarFailure] : [];
  const tracksById = new Map();
  for (const [index, descriptor] of descriptors.entries()) {
    try {
      const track = await inspectTrack(directory, descriptor, checkpoint.tracks[index], checkpoint.elapsedMs);
      tracksById.set(descriptor.id, track);
      if (!track.meta.capturedFrames) diagnostics.push(descriptor.id + ': no WASAPI frames; timeline padding only');
      else if (track.meta.capturedFrames === track.meta.silentFrames) diagnostics.push(descriptor.id + ': only WASAPI silent frames');
    } catch (err) {
      diagnostics.push(descriptor.id + ': ' + err.message);
    }
  }
  // A padding-only file may preserve the timeline, but cannot by itself count as a recording.
  if (![...tracksById.values()].some(({ meta }) => meta.capturedFrames > 0)) {
    throw recorderError('RECORDER_NO_TRACKS', 'No usable recorder tracks: ' + diagnostics.join('; '));
  }
  // A system track that only ever held silent frames is the "wrong endpoint" signature. It
  // must reach the user as a warning, not stay buried in diagnostics.
  const warnings = [];
  const systemTrack = tracksById.get('system');
  if (systemTrack && systemTrack.meta.capturedFrames > 0 &&
    systemTrack.meta.capturedFrames === systemTrack.meta.silentFrames) {
    warnings.push({ code: 'RECORDER_SYSTEM_SILENT', message: recorderMessage('RECORDER_SYSTEM_SILENT') });
  }
  const tracks = [];
  for (const descriptor of descriptors) {
    const track = tracksById.get(descriptor.id);
    if (!track) continue;
    try {
      await publishTrack(track);
      tracks.push({ ...track.meta, id: descriptor.id, path: track.final, label: descriptor.label });
    } catch (err) {
      diagnostics.push(descriptor.id + ": could not publish WAV: " + err.message);
    }
  }
  if (!tracks.some(track => track.capturedFrames > 0)) {
    throw recorderError('RECORDER_NO_TRACKS', 'Could not publish usable recorder tracks: ' + diagnostics.join('; '));
  }
  if ((checkpoint.elapsedMs ?? 0) >= 5000) {
    for (const track of tracks) {
      if ((track.capturedFrames ?? 0) === 0) {
        warnings.push('部分音轨未采集到有效音频帧（' + (track.label || track.id) + '）。');
      }
    }
  }
  const complete = checkpoint.status === 'stopped' && checkpoint.reason === 'stop' &&
    !sidecarFailure && tracks.length === descriptors.length;
  if (!complete) diagnostics.push('Salvaged from ' + checkpoint.status + ' checkpoint (' + checkpoint.reason + ')');
  return { tracks, elapsedMs: checkpoint.elapsedMs, status: complete ? 'stopped' : 'recovered', manifestPath,
    timeline: checkpoint.timeline, diagnostics, warnings };
}

export async function recoverRecording(dir) {
  const res = await finalizeRecording(dir);
  try {
    const manifestPath = path.join(dir, 'bridge-session.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    if (manifest?.version === 2 && manifest.systemFile) {
      const epPath = path.join(dir, path.basename(manifest.systemFile));
      const stat = await fs.lstat(epPath);
      if (stat.isFile() && stat.size >= 44) {
        const rest = (res.tracks || []).filter(t => t.id !== 'system');
        res.tracks = [...rest, { id: 'system', label: '系统声音', path: epPath }];
        if (manifest.syncQuality === 'degraded') {
          res.warnings = [...(res.warnings || []), recorderMessage('RECORDER_BRIDGE_SYNC_DEGRADED')];
        }
      }
    }
  } catch { /* no bridge-session.json */ }
  return res;
}

// Device selection travels through the environment, never argv: endpoint ids contain
// braces and dots, and the sidecar contract stays "one directory, one control pipe".
export function deviceEnv(devices = {}) {
  const env = {};
  const mic = typeof devices.micDeviceId === 'string' ? devices.micDeviceId.trim() : '';
  const system = typeof devices.systemDeviceId === 'string' ? devices.systemDeviceId.trim() : '';
  const policy = devices.systemPolicy === 'auto-comm' ? 'auto-comm'
    : devices.systemPolicy === 'process' ? 'process' : 'default';
  if (mic) env.MEETING_RECORDER_MIC_DEVICE = mic;
  if (system) env.MEETING_RECORDER_SYSTEM_DEVICE = system;
  if (policy !== 'default') env.MEETING_RECORDER_SYSTEM_POLICY = policy;
  // Process-loopback mode: optional explicit PID override for testing / advanced use.
  const pid = Number(devices.processPid);
  if (policy === 'process' && Number.isInteger(pid) && pid > 0) {
    env.MEETING_RECORDER_PROCESS_PID = String(pid);
  }
  return env;
}

function powershellPath() {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  return path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function spawnRecorder(directory, devices) {
  return spawn(powershellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', script], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...deviceEnv(devices), MEETING_RECORDER_DIRECTORY: directory },
  });
}

// One-shot read-only inventory for the settings page. Bounded, no capture, no files.
export async function listAudioDevices({ signal, timeoutMs = 15000 } = {}) {
  if (process.platform !== 'win32') throw recorderError('RECORDER_PLATFORM', 'Windows is required for WASAPI recording');
  const child = spawn(powershellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', script, '-ListDevices'], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env },
  });
  return await new Promise((resolve, reject) => {
    let stdout = '', stderr = '', settled = false;
    const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(value); } };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(reject, recorderError('RECORDER_TIMEOUT', 'Audio device enumeration timed out')); }, timeoutMs);
    const onAbort = () => { try { child.kill(); } catch {} finish(reject, recorderError('RECORDER_ABORTED', 'Recorder host has shut down')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2048); });
    child.on('error', err => finish(reject, recorderError('RECORDER_EXIT', err.message)));
    child.once('close', code => {
      const line = stdout.split(/\r?\n/).find(item => item.startsWith('devices '));
      if (code === 0 && line) {
        try {
          const value = JSON.parse(line.slice(8));
          finish(resolve, {
            render: Array.isArray(value.render) ? value.render : [],
            capture: Array.isArray(value.capture) ? value.capture : [],
            renderDefaultConsole: value.renderDefaultConsole || '',
            renderDefaultCommunications: value.renderDefaultCommunications || '',
            captureDefaultConsole: value.captureDefaultConsole || '',
            captureDefaultCommunications: value.captureDefaultCommunications || '',
          });
          return;
        } catch { /* fall through to structured failure */ }
      }
      const fault = /^error (RECORDER_[A-Z_]+)/m.exec(stdout);
      finish(reject, recorderError(fault?.[1] || 'RECORDER_EXIT', fault ? recorderMessage(fault[1]) : stderr.trim() || 'Audio device enumeration failed (' + code + ')'));
    });
    child.stdin.end();
  });
}

// Built-in test chime for the settings page. The probe can only meter what the outputs
// actually play, so the panel synthesises a short, soft chime locally instead of asking the
// user to start music. The WAV is written into the OS temp directory, never into the meeting
// store, and is removed when the probe finishes.
const TONE_SAMPLE_RATE = 48000;
// Three rising bell notes (G5 · C6 · E6). Each note is a few decaying partials, which is what a
// struck glass sounds like: pleasant at any volume, and over in under two seconds.
const CHIME_NOTES = [[783.99, 0], [1046.5, 180], [1318.51, 360]];
// [frequency ratio, gain, decay time constant in seconds]; higher partials fade faster.
const CHIME_PARTIALS = [[1, 1, 0.42], [2, 0.4, 0.24], [3.01, 0.16, 0.14], [4.2, 0.07, 0.08]];
const CHIME_DURATION_MS = 1800;
const CHIME_PEAK = 0.6;

export function testToneWave({ durationMs = CHIME_DURATION_MS, sampleRate = TONE_SAMPLE_RATE } = {}) {
  const total = Math.max(500, Math.min(15000, Math.round(durationMs) || CHIME_DURATION_MS));
  const frames = Math.round(total * sampleRate / 1000);
  const mix = new Float64Array(frames);
  let loudest = 0;
  for (const [frequency, startMs] of CHIME_NOTES) {
    const start = Math.round(startMs * sampleRate / 1000);
    for (let i = start; i < frames; i++) {
      const t = (i - start) / sampleRate;
      let value = 0;
      for (const [ratio, gain, tau] of CHIME_PARTIALS) value += gain * Math.exp(-t / tau) * Math.sin(2 * Math.PI * frequency * ratio * t);
      // A 4 ms attack removes the click without softening the strike.
      value *= Math.min(1, t / 0.004);
      mix[i] += value;
      if (Math.abs(mix[i]) > loudest) loudest = Math.abs(mix[i]);
    }
  }
  const data = Buffer.alloc(frames * 4); // 16-bit stereo
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(mix[i] / loudest * CHIME_PEAK * 32767);
    data.writeInt16LE(sample, i * 4);
    data.writeInt16LE(sample, i * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

// Renders the tone straight to one WASAPI endpoint. System.Media.SoundPlayer cannot pick a
// device at all: it always plays to the console default, so a test could "pass" while the
// recorder captured a different endpoint. PlayTone reports the endpoint it really rendered to.
async function playToneFile(file, endpointId, signal, timeoutMs) {
  if (process.platform !== 'win32') throw recorderError('RECORDER_PLATFORM', 'Windows is required for system audio playback');
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-PlayTone', '-ToneFile', file];
  if (endpointId) args.push('-ToneEndpoint', endpointId);
  const child = spawn(powershellPath(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } });
  return await new Promise((resolve, reject) => {
    let stdout = '', stderr = '', settled = false;
    const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(value); } };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(reject, recorderError('RECORDER_TIMEOUT', 'System test tone timed out')); }, timeoutMs);
    const onAbort = () => { try { child.kill(); } catch {} finish(reject, recorderError('RECORDER_ABORTED', 'System test tone cancelled')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-4096); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2048); });
    child.on('error', err => finish(reject, recorderError('RECORDER_EXIT', err.message)));
    child.once('close', code => {
      const line = stdout.split(/\r?\n/).find(item => item.startsWith('tone-played '));
      if (code === 0 && line) {
        try {
          const value = JSON.parse(line.slice(12));
          finish(resolve, { endpointId: value.endpointId || '', endpointName: value.endpointName || '', frames: value.frames || 0 });
          return;
        } catch { /* fall through */ }
      }
      const fault = /^error (RECORDER_[A-Z_]+)/m.exec(stdout + '\n' + stderr);
      finish(reject, recorderError(fault?.[1] || 'RECORDER_TONE_FAILED', stderr.trim() || 'System test tone failed (' + code + ')'));
    });
  });
}

// Play the built-in test tone through the endpoint the probe actually opened, so the
// system track meters the same device a real meeting would route call audio to. The tone
// starts only after the probe reports its endpoint (bounded wait), because spawning
// PowerShell + Add-Type can take longer than a fixed delay. A tone that never reaches the
// endpoint is reported as a warning plus testTone.matchesCapture = false; it is never
// silently upgraded to a passing test.
// The chime lasts under two seconds; four is enough to hear it and see the meter settle.
export async function probeWithTestTone({ devices = {}, durationMs = 4000, track = 'both', signal, onTelemetry } = {}) {
  const ms = Math.max(2000, Math.min(15000, Math.round(durationMs) || 4000));
  const wav = path.join(process.env.TEMP || process.env.TMP || '.', 'dsh-meeting-tone-' + process.pid + '-' + Date.now() + '.wav');
  await fs.writeFile(wav, testToneWave());
  const openWait = () => new Promise(resolve => {
    const started = Date.now();
    const poll = () => { if (openSeen || signal?.aborted || Date.now() - started > 3000) resolve(openSeen); else setTimeout(poll, 50); };
    poll();
  });
  let openSeen = null;
  const playback = (async () => {
    await openWait();
    if (signal?.aborted) return null;
    try {
      return await playToneFile(wav, openSeen?.sysEndpointId || '', signal, ms + 20000);
    } catch (error) {
      if (signal?.aborted) return null;
      return { error };
    }
  })();
  try {
    const result = await probeAudioDevices({
      devices, durationMs: ms, track, signal, onTelemetry,
      onOpen: value => { openSeen = value; },
    });
    const outcome = await playback;
    if (process.env.MEETING_TONE_DEBUG === '1' && outcome?.error) console.error('tone-debug', outcome.error.code, outcome.error.message);
    const tone = outcome?.error ? { code: 'RECORDER_TONE_FAILED', message: recorderMessage('RECORDER_TONE_FAILED') } : null;
    if (tone && !result.warnings.some(item => item.code === tone.code)) result.warnings.push(tone);
    const captureId = result.open?.sysEndpointId || '';
    const playedId = outcome && !outcome.error ? outcome.endpointId : '';
    const matchesCapture = !tone && Boolean(playedId) && (!captureId || playedId.toLowerCase() === captureId.toLowerCase());
    if (!tone && !matchesCapture) {
      result.warnings.push({ code: 'RECORDER_TONE_ENDPOINT_MISMATCH', message: recorderMessage('RECORDER_TONE_ENDPOINT_MISMATCH') });
    }
    return {
      ...result,
      testTone: {
        played: !tone,
        durationMs: ms,
        endpointId: playedId,
        endpointName: outcome?.endpointName || '',
        matchesCapture,
      },
    };
  } finally {
    await fs.rm(wav, { force: true }).catch(() => {});
  }
}

// Settings-page level probe: opens the same endpoints a recording would open and
// meters them for a bounded window. The caller must refuse it during a live meeting.
export async function probeAudioDevices({ devices = {}, durationMs = 4000, track = 'both', signal, onTelemetry, onOpen, spawnProbe } = {}) {
  if (!spawnProbe && process.platform !== 'win32') throw recorderError('RECORDER_PLATFORM', 'Windows is required for WASAPI recording');
  const ms = Math.max(500, Math.min(15000, Math.round(durationMs) || 4000));
  const probeTrack = ['mic', 'system', 'both'].includes(track) ? track : 'both';
  const child = spawnProbe ? spawnProbe() : spawn(powershellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', script, '-Probe', '-ProbeMs', String(ms), '-ProbeTrack', probeTrack], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...deviceEnv(devices) },
  });
  return await new Promise((resolve, reject) => {
    let stderr = '', settled = false, lastTelemetry = null, openEvent = null, fault = null;
    // Each telemetry line covers one short window and TakeRms() resets the host counters on
    // read, so the last line alone describes only the final 300 ms of the probe.
    const peak = { micRms: 0, sysRms: 0 };
    const warnings = [];
    const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(value); } };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(reject, recorderError('RECORDER_TIMEOUT', 'Audio level probe timed out')); }, ms + 20000);
    const onAbort = () => { try { child.kill(); } catch {} finish(reject, recorderError('RECORDER_ABORTED', 'Recorder host has shut down')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2048); });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (line.startsWith('telemetry ')) {
        try {
          const value = JSON.parse(line.slice(10));
          if (value && typeof value === 'object') {
            lastTelemetry = value;
            peak.micRms = Math.max(peak.micRms, Number(value.micRms) || 0);
            peak.sysRms = Math.max(peak.sysRms, Number(value.sysRms) || 0);
            onTelemetry?.(value);
          }
        } catch { /* diagnostics only */ }
        return;
      }
      if (line.startsWith('event ')) {
        try { const value = JSON.parse(line.slice(6)); if (value?.type === 'probe-open') { openEvent = value; onOpen?.(value); } } catch {}
        return;
      }
      const signalLine = /^(warn|error) (RECORDER_[A-Z_]+)(?: (.*))?$/.exec(line);
      if (signalLine) {
        if (signalLine[1] === 'error') fault = { code: signalLine[2], message: recorderMessage(signalLine[2], signalLine[3]) };
        else if (!warnings.some(item => item.code === signalLine[2])) warnings.push({ code: signalLine[2], message: recorderMessage(signalLine[2], signalLine[3]) });
      }
    });
    child.on('error', err => finish(reject, recorderError('RECORDER_EXIT', err.message)));
    child.once('close', code => {
      if (code === 0 && !fault) {
        // Report the loudest window, not the final one: the built-in chime is 1.8 s inside a
        // 4 s probe, so judging on the tail said "no sound" right after a chime was heard.
        const telemetry = lastTelemetry ? { ...lastTelemetry, micRms: peak.micRms, sysRms: peak.sysRms } : null;
        finish(resolve, { durationMs: ms, telemetry, open: openEvent, warnings });
      } else {
        finish(reject, recorderError(fault?.code || 'RECORDER_EXIT', fault?.message || stderr.trim() || 'Audio level probe failed (' + code + ')'));
      }
    });
    child.stdin.end();
  });
}

// Process-loopback probe: captures audio from the meeting process tree instead of an endpoint.
// Returns telemetry compatible with probeAudioDevices so the UI meter works unchanged.
export async function probeProcessLoopback({ devices = {}, durationMs = 6000, signal, onTelemetry } = {}) {
  if (process.platform !== 'win32') throw recorderError('RECORDER_PLATFORM', 'Windows is required for WASAPI recording');
  const ms = Math.max(1000, Math.min(15000, Math.round(durationMs) || 6000));
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-ProcessProbe', '-ProcessProbeMs', String(ms)];
  const env = { ...process.env, ...deviceEnv(devices) };
  const child = spawn(powershellPath(), args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
  return await new Promise((resolve, reject) => {
    let stderr = '', settled = false, lastTelemetry = null, fault = null;
    const warnings = [];
    const finish = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(value); } };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(reject, recorderError('RECORDER_TIMEOUT', 'Process loopback probe timed out')); }, ms + 20000);
    const onAbort = () => { try { child.kill(); } catch {} finish(reject, recorderError('RECORDER_ABORTED', 'Recorder host has shut down')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2048); });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      // ProcessProbe emits "process-probe-done {...}" as final summary; convert to telemetry shape.
      if (line.startsWith('process-probe-done ')) {
        try {
          const v = JSON.parse(line.slice(19));
          lastTelemetry = { ms, micRms: 0, sysRms: v.rms ?? 0, micState: 'ok', sysState: v.packets > 0 ? 'ok' : 'silent', sysSessionCount: 0, sysSilentOnly: (v.silent ?? 0) > 0 && (v.packets ?? 0) === (v.silent ?? 0) };
          onTelemetry?.(lastTelemetry);
        } catch {}
        return;
      }
      if (line.startsWith('event ')) {
        try { const v = JSON.parse(line.slice(6)); if (v?.type === 'process-target' || v?.type === 'process-activated') { /* informational */ } } catch {}
        return;
      }
      const signalLine = /^(warn|error) (RECORDER_[A-Z_]+)(?: (.*))?$/.exec(line);
      if (signalLine) {
        if (signalLine[1] === 'error') fault = { code: signalLine[2], message: recorderMessage(signalLine[2], signalLine[3]) };
        else if (!warnings.some(item => item.code === signalLine[2])) warnings.push({ code: signalLine[2], message: recorderMessage(signalLine[2], signalLine[3]) });
      }
    });
    child.on('error', err => finish(reject, recorderError('RECORDER_EXIT', err.message)));
    child.once('close', code => {
      if (code === 0 && !fault) {
        finish(resolve, { durationMs: ms, telemetry: lastTelemetry, open: null, warnings, processMode: true });
      } else {
        finish(reject, recorderError(fault?.code || 'RECORDER_EXIT', fault?.message || stderr.trim() || 'Process loopback probe failed (' + code + ')'));
      }
    });
    child.stdin.end();
  });
}

function sidecar(child, onHeartbeat, options = {}) {
  let stderr = '', failure, closed = false, watchdog;
  const pendingQueue = [];
  // The recorder extends its stdout contract without breaking the original
  // "heartbeat|recording|paused|stopped <ms>" lines: telemetry/warn/error/event are optional.
  const state = { telemetry: null, warnings: [], events: [], fault: null };
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    const result = /^(heartbeat|recording|pausing|paused|resuming|stopping|stopped) (\d+(?:\.\d+)?)$/.exec(line);
    if (result) {
      const verb = result[1];
      const ms = Number(result[2]);
      if (!Number.isFinite(ms)) return;
      if (verb === 'heartbeat') {
        onHeartbeat(ms);
        return;
      }
      const idx = pendingQueue.findIndex(entry => (!entry.acked && entry.interim === verb) || entry.final === verb);
      if (idx !== -1) {
        const entry = pendingQueue[idx];
        if (!entry.acked && entry.interim === verb) {
          entry.acked = true;
          clearTimeout(entry.ackTimer);
          entry.resolveAck({ status: verb, elapsedMs: ms });
        } else if (entry.final === verb) {
          pendingQueue.splice(idx, 1);
          clearTimeout(entry.ackTimer);
          clearTimeout(entry.completeTimer);
          if (!entry.acked) {
            entry.acked = true;
            entry.resolveAck({ status: verb, elapsedMs: ms });
          }
          entry.resolveDone({ status: verb, elapsedMs: ms });
        }
        return;
      }
      if (verb === 'paused') {
        const resumeIdx = pendingQueue.findIndex(entry => entry.final === 'recording' && !entry.acked);
        if (resumeIdx !== -1) {
          const entry = pendingQueue.splice(resumeIdx, 1)[0];
          clearTimeout(entry.ackTimer);
          clearTimeout(entry.completeTimer);
          const diskWarn = state.warnings.find(w => w.code === 'RECORDER_DISK_AUTO_PAUSED') ?? state.warnings.find(w => w.code === 'RECORDER_DISK_LOW');
          const err = Object.assign(
            recorderError(diskWarn ? diskWarn.code : 'RECORDER_EXIT', diskWarn?.message || 'Recorder remained paused'),
            { keepPaused: true }
          );
          entry.acked = true;
          entry.rejectAck(err);
          entry.rejectDone(err);
          return;
        }
      }
      if (verb === 'paused' || verb === 'stopped') {
        options.onUnsolicitedStatus?.(verb, ms);
      }
      return;
    }
    if (line.startsWith('telemetry ')) {
      try {
        const value = JSON.parse(line.slice(10));
        if (value && typeof value === 'object' && !Array.isArray(value)) state.telemetry = value;
      } catch { /* a torn telemetry line must never break the control loop */ }
      return;
    }
    const signal = /^(warn|error) (RECORDER_[A-Z_]+)(?: (.*))?$/.exec(line);
    if (signal) {
      const message = recorderMessage(signal[2], signal[3]);
      if (signal[1] === 'error') state.fault = { code: signal[2], message };
      else if (state.warnings.length < 20 && !state.warnings.some(item => item.code === signal[2]))
        state.warnings.push({ code: signal[2], message });
      return;
    }
    if (line.startsWith('event ')) {
      try {
        const value = JSON.parse(line.slice(6));
        if (value && typeof value === 'object') {
          state.events.push(value);
          if (state.events.length > 20) state.events.shift();
          if (value.type === 'system-sound-resumed') {
            state.warnings = state.warnings.filter(item => item.code !== 'RECORDER_SYSTEM_NO_PACKETS' &&
              item.code !== 'RECORDER_SYSTEM_SILENT' && item.code !== 'RECORDER_SYSTEM_ENDPOINT_UNUSED');
            state.events = state.events.filter(event => !['system-no-packets', 'system-silent', 'endpoint-unused'].includes(event.type));
          }
          // Structured events become user-facing warnings; the native side also prints a
          // "warn RECORDER_*" line, so the duplicate check keeps the banner single-source.
          const eventCode = { 'endpoint-mismatch': 'RECORDER_ENDPOINT_MISMATCH',
            'system-no-packets': 'RECORDER_SYSTEM_NO_PACKETS',
            'system-silent': 'RECORDER_SYSTEM_SILENT',
            'endpoint-unused': 'RECORDER_SYSTEM_ENDPOINT_UNUSED' }[value.type];
          if (eventCode && state.warnings.length < 20 &&
            !state.warnings.some(item => item.code === eventCode)) {
            state.warnings.push({ code: eventCode, message: recorderMessage(eventCode) });
          }
        }
      } catch { /* diagnostics only */ }
    }
  });
  child.stdin.on('error', err => { failure ||= err; });
  child.on('error', err => { failure ||= err; });
  const exited = new Promise(resolve => {
    child.once('close', (code, signal) => {
      closed = true;
      clearTimeout(watchdog);
      const fault = state.fault;
      resolve({ code, signal, stderr: stderr.trim(), failure, fault,
        telemetry: state.telemetry, warnings: state.warnings.slice(), events: state.events.slice() });
      while (pendingQueue.length) {
        const entry = pendingQueue.shift();
        clearTimeout(entry.ackTimer);
        clearTimeout(entry.completeTimer);
        const err = recorderError(fault?.code || 'RECORDER_EXIT', fault ? fault.message : stderr.trim() || failure?.message ||
          'Windows recorder exited before acknowledging ' + entry.final + ' (' + (signal || code) + ')');
        if (!entry.acked) { entry.acked = true; entry.rejectAck(err); }
        entry.rejectDone(err);
      }
    });
  });
  function shutdown() {
    if (closed) return;
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
    // EOF is the graceful shutdown path. Do not leave a stuck audio client running.
    watchdog ||= setTimeout(() => { if (!closed) child.kill(); }, 5000);
  }
  function command(name, spec) {
    const config = typeof spec === 'string'
      ? { interim: null, final: spec, ackTimeoutMs: 5000, completeTimeoutMs: 5000 }
      : spec;
    if (closed || child.stdin.destroyed || child.stdin.writableEnded) {
      const err = recorderError('RECORDER_EXIT', stderr.trim() || 'Windows recorder control pipe closed');
      return { ack: Promise.reject(err), done: Promise.reject(err) };
    }
    let resolveAck, rejectAck, resolveDone, rejectDone;
    const ack = new Promise((res, rej) => { resolveAck = res; rejectAck = rej; });
    const done = new Promise((res, rej) => { resolveDone = res; rejectDone = rej; });
    const entry = {
      name,
      interim: config.interim || null,
      final: config.final,
      acked: false,
      resolveAck,
      rejectAck,
      resolveDone,
      rejectDone,
      ackTimer: null,
      completeTimer: null,
    };
    const removeEntry = () => {
      const i = pendingQueue.indexOf(entry);
      if (i !== -1) pendingQueue.splice(i, 1);
    };
    entry.ackTimer = setTimeout(() => {
      if (entry.acked) return;
      removeEntry();
      clearTimeout(entry.completeTimer);
      const err = recorderError('RECORDER_TIMEOUT', 'Windows recorder did not acknowledge ' + name);
      entry.acked = true;
      entry.rejectAck(err);
      entry.rejectDone(err);
      shutdown();
    }, config.ackTimeoutMs ?? 5000);
    entry.completeTimer = setTimeout(() => {
      removeEntry();
      clearTimeout(entry.ackTimer);
      const err = recorderError('RECORDER_TIMEOUT', 'Windows recorder did not complete ' + name);
      if (!entry.acked) {
        entry.acked = true;
        entry.rejectAck(err);
      }
      entry.rejectDone(err);
      shutdown();
    }, config.completeTimeoutMs ?? 15000);
    pendingQueue.push(entry);
    child.stdin.write(name + '\n', err => {
      if (err) {
        removeEntry();
        clearTimeout(entry.ackTimer);
        clearTimeout(entry.completeTimer);
        if (!entry.acked) { entry.acked = true; entry.rejectAck(err); }
        entry.rejectDone(err);
      }
    });
    return { ack, done };
  }
  return {
    command, exited, shutdown,
    get telemetry() { return state.telemetry; },
    get warnings() { return state.warnings; },
    get events() { return state.events; },
    get fault() { return state.fault; },
  };
}

// Checkpoints arrive about once per second. Allow for bounded rename retries and slow flushes.
const heartbeatTimeoutMs = 6000;
export function createRecorder({
  signal,
  spawnSidecar,
  now = () => performance.now(),
  onStatus,
  inspectEnvironment = inspectVdiEnvironment,
  bridgeFactory = createBridgeSession,
  bridgeProbe = probeBridgeAvailability,
} = {}) {
  const spawnImpl = spawnSidecar ?? ((directory, devices) => spawnRecorder(directory, devices));
  let status = 'idle', directory, worker, previousMs = 0, startedAt, result, recorderFailure;
  let lastHeartbeatAt, awaitingHeartbeatSince, committedElapsedMs;
  let queue = Promise.resolve();
  let transitionEpoch = 0, inFlightTransition = null;
  let envAssessment = null, bridgeSession = null, bridgePollTimer = null, bridgeHeartbeat = null;
  let bridgeWarnings = [], bridgeLostWarned = false, hdxBypassWarned = false, localStartedAtUtc = null, activeBridgeMode = 'auto';
  const active = () => ['starting', 'recording', 'pausing', 'paused', 'resuming', 'stopping'].includes(status);

  function stopBridgePolling() {
    if (bridgePollTimer) { clearInterval(bridgePollTimer); bridgePollTimer = null; }
  }

  function pushBridgeWarning(code) {
    if (!bridgeWarnings.some(w => w.code === code)) {
      bridgeWarnings.push({ code, message: recorderMessage(code) });
    }
  }

  function computeCombinedTelemetry(localTel) {
    if (!localTel && !bridgeHeartbeat) return null;
    const base = localTel ? { ...localTel } : { ms: 0, micRms: 0, sysRms: 0 };
    if (bridgeSession) {
      if (bridgeHeartbeat && !bridgeHeartbeat.stale) {
        base.sysRms = bridgeHeartbeat.sysRms;
        base.sysSilentMs = bridgeHeartbeat.sysSilentMs;
        if (Number.isFinite(bridgeHeartbeat.diskFreeMb)) {
          base.diskFreeMb = Number.isFinite(base.diskFreeMb)
            ? Math.min(base.diskFreeMb, bridgeHeartbeat.diskFreeMb)
            : bridgeHeartbeat.diskFreeMb;
        }
        base.systemCaptureSource = 'endpoint';
      } else {
        base.sysRms = 0;
        base.systemCaptureSource = 'endpoint-lost';
      }
    }
    return base;
  }

  function evaluateBypassWarning(localTel) {
    if (bridgeSession || hdxBypassWarned || !envAssessment) return;
    if (!localTel) return;
    const runtime = {
      sysSilentDurationMs: Number(localTel.sysSilentMs) || 0,
      sysNonSilentPackets: Number(localTel.sysNonSilentPackets ?? (localTel.sysRms > 0.001 ? 1 : 0)),
      micActive: Number(localTel.micRms) > 0.001,
      bridgeHealthy: false,
    };
    const assessed = assessCaptureEnvironment(envAssessment.hdxEvidence, runtime);
    if (shouldWarnVdiHdxBypass(assessed, runtime)) {
      hdxBypassWarned = true;
      pushBridgeWarning('RECORDER_VDI_HDX_BYPASS');
    }
  }

  function health(at = now()) {
    const lastHeartbeatAgeMs = lastHeartbeatAt === undefined ? null : Math.max(0, at - lastHeartbeatAt);
    const awaitingAge = at - (awaitingHeartbeatSince ?? at);
    const capturing = status === 'recording' || status === 'paused';
    const stale = capturing && (lastHeartbeatAgeMs ?? awaitingAge) >= heartbeatTimeoutMs;
    const localTel = worker?.telemetry ?? null;
    evaluateBypassWarning(localTel);
    const rawWarnings = [...(worker?.warnings ?? []), ...bridgeWarnings];
    const warnings = hdxBypassWarned
      ? rawWarnings.filter(w => w.code !== 'RECORDER_SYSTEM_SILENT' && w.code !== 'RECORDER_SYSTEM_NO_PACKETS')
      : rawWarnings;
    return {
      state: stale ? 'stale' : capturing ? 'healthy' : status,
      code: stale ? 'RECORDER_HEARTBEAT_STALE' : recorderFailure?.code ?? null,
      message: stale ? recorderMessage('RECORDER_HEARTBEAT_STALE') : recorderFailure?.message ?? null,
      lastHeartbeatAgeMs, committedElapsedMs: committedElapsedMs ?? null,
      telemetry: computeCombinedTelemetry(localTel),
      warnings,
      events: worker?.events ?? [],
      ...(envAssessment ? { environment: envAssessment } : {}),
    };
  }
  function elapsedMs() {
    const at = now();
    if (health(at).state === 'stale' || status === 'failed') return committedElapsedMs ?? 0;
    return Math.max(committedElapsedMs ?? 0, previousMs + (startedAt === undefined ? 0 : at - startedAt));
  }
  const serial = (operation) => {
    const task = queue.then(operation);
    queue = task.catch(() => {});
    return task;
  };
  const abort = () => { stopBridgePolling(); worker?.shutdown(); };
  function setStatus(next, ms) {
    previousMs = ms;
    startedAt = next === 'recording' ? now() : undefined;
    status = next;
  }
  function saveResult(finalized) {
    result = finalized;
    committedElapsedMs = finalized.elapsedMs;
    recorderFailure = undefined;
    setStatus(finalized.status, finalized.elapsedMs);
    return finalized;
  }
  function assertNotAborted() {
    if (signal?.aborted) throw recorderError('RECORDER_ABORTED', 'Recorder host has shut down');
  }
  async function transition(name, spec) {
    const epoch = ++transitionEpoch;
    const config = typeof spec === 'string'
      ? { interim: null, final: spec, ackTimeoutMs: 5000, completeTimeoutMs: 5000 }
      : spec;
    try {
      const cmd = worker.command(name, config);
      cmd.done.catch(() => {});
      const ack = await cmd.ack;
      if (name !== 'stop') assertNotAborted();
      if (ack.status === config.final) {
        if (name === 'pause' || name === 'resume') lastHeartbeatAt = now();
        setStatus(name === 'stop' ? 'stopping' : config.final, ack.elapsedMs);
        await cmd.done;
        return;
      }
      // Two-stage transition: interim ack (pausing/resuming/stopping) arrived fast.
      setStatus(name === 'stop' ? 'stopping' : ack.status, ack.elapsedMs);
      if (name !== 'stop') onStatus?.({ status: ack.status, elapsedMs: ack.elapsedMs });
      const donePromise = cmd.done.then(done => {
        if (epoch === transitionEpoch && name !== 'stop' && status === ack.status) {
          lastHeartbeatAt = now();
          setStatus(config.final, done.elapsedMs);
          onStatus?.({ status: config.final, elapsedMs: done.elapsedMs });
        }
        return done;
      }, async err => {
        if (epoch === transitionEpoch && status !== 'stopping' && status !== 'stopped' && status !== 'failed') {
          worker.shutdown();
          await worker.exited;
          recorderFailure = worker.fault ? { ...worker.fault } : { code: err.code || 'RECORDER_EXIT', message: err.message };
          const wrapped = recorderError(recorderFailure.code, recorderFailure.message, err);
          setStatus('failed', committedElapsedMs ?? 0);
          onStatus?.({ status: 'failed', error: wrapped, elapsedMs: committedElapsedMs ?? 0 });
        }
        throw err;
      });
      if (name === 'stop') {
        config.onAccepted?.({ status: 'stopping', elapsedMs: ack.elapsedMs });
        await donePromise;
      } else {
        inFlightTransition = donePromise.catch(() => {}).finally(() => {
          if (inFlightTransition === tracked) inFlightTransition = null;
        });
        const tracked = inFlightTransition;
      }
    } catch (err) {
      if (err?.keepPaused && status === 'paused') throw err;
      worker.shutdown();
      await worker.exited;
      // A structured sidecar error (RECORDER_*) wins over the generic control-pipe exit.
      recorderFailure = worker.fault ? { ...worker.fault } : { code: err.code || 'RECORDER_EXIT', message: err.message };
      setStatus('failed', committedElapsedMs ?? 0);
      throw recorderError(recorderFailure.code, recorderFailure.message, err);
    }
  }
  return {
    start: (dir, devices) => serial(async () => {
      assertNotAborted();
      if (active()) throw new Error('Recorder already active');
      if (!spawnSidecar && process.platform !== 'win32') throw recorderError('RECORDER_PLATFORM', 'Windows is required for WASAPI recording');
      const bridgeCfg = devices?.endpointBridge;
      const bridgeMode = bridgeCfg?.mode || 'auto';
      const bridgeRoot = typeof bridgeCfg?.root === 'string' ? bridgeCfg.root.trim() : '';
      activeBridgeMode = bridgeMode;
      let useBridge = false;
      if (bridgeMode === 'required') {
        if (!bridgeRoot) throw recorderError('RECORDER_BRIDGE_UNAVAILABLE', recorderMessage('RECORDER_BRIDGE_UNAVAILABLE'));
        const avail = await bridgeProbe(bridgeRoot).catch(() => ({ available: false }));
        if (!avail.available) throw recorderError('RECORDER_BRIDGE_UNAVAILABLE', recorderMessage('RECORDER_BRIDGE_UNAVAILABLE'));
        useBridge = true;
      }
      envAssessment = bridgeMode === 'off' ? null : await Promise.resolve(inspectEnvironment({ signal })).catch(() => null);
      if (bridgeMode === 'auto' && bridgeRoot && !useBridge) {
        const avail = await bridgeProbe(bridgeRoot).catch(() => ({ available: false }));
        if (avail.available && (envAssessment?.vdiProvider === 'citrix' || bridgeCfg?.preferBridge)) {
          useBridge = true;
        }
      }
      const requested = path.resolve(dir);
      await fs.mkdir(requested, { recursive: true });
      const target = await fs.realpath(requested);
      const reserved = new Set([checkpointName, checkpointName + '.tmp', '.recorder-lock',
        ...descriptors.flatMap(({ file }) => [file, file + '.partial'])]);
      if ((await fs.readdir(target)).some(file => reserved.has(file.toLowerCase()) ||
        /^recorder-checkpoint\.json\.[0-9a-f]{32}\.tmp$/i.test(file))) {
        throw recorderError('RECORDER_DIRECTORY_USED', 'Recorder output directory is already in use');
      }
      assertNotAborted();
      directory = target;
      result = lastHeartbeatAt = awaitingHeartbeatSince = committedElapsedMs = recorderFailure = undefined;
      bridgeSession = null; bridgeHeartbeat = null; bridgeWarnings = []; bridgeLostWarned = false; hdxBypassWarned = false; localStartedAtUtc = null;
      stopBridgePolling();
      setStatus('starting', 0);
      let current;
      try {
        current = worker = sidecar(spawnImpl(directory, devices), ms => {
          if (worker !== current || (committedElapsedMs !== undefined && ms < committedElapsedMs)) return;
          committedElapsedMs = ms;
          lastHeartbeatAt = now();
        }, {
          onUnsolicitedStatus(verb, ms) {
            if (worker !== current) return;
            if (verb === 'paused' && status === 'recording') {
              lastHeartbeatAt = now();
              setStatus('paused', ms);
              onStatus?.({ status: 'paused', elapsedMs: ms });
            } else if (verb === 'stopped' && ['recording', 'paused', 'pausing', 'resuming'].includes(status)) {
              lastHeartbeatAt = now();
              setStatus('stopped', ms);
              onStatus?.({ status: 'stopped', elapsedMs: ms });
            }
          },
        });
      } catch (err) {
        worker = undefined;
        recorderFailure = { code: err.code || 'RECORDER_EXIT', message: err.message };
        setStatus('failed', 0);
        throw err;
      }
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      void current.exited.then(exit => {
        signal?.removeEventListener('abort', abort);
        if (worker === current && ['starting', 'recording', 'pausing', 'paused', 'resuming'].includes(status)) {
          stopBridgePolling();
          recorderFailure = exit.fault ? { ...exit.fault } : { code: 'RECORDER_EXIT', message: exit.stderr || exit.failure?.message ||
            'Windows recorder exited unexpectedly (' + (exit.signal || exit.code) + ')' };
          setStatus('failed', committedElapsedMs ?? 0);
        }
      });
      await transition('start', { interim: null, final: 'recording', ackTimeoutMs: 30000, completeTimeoutMs: 30000 });
      awaitingHeartbeatSince = now();
      localStartedAtUtc = new Date().toISOString();
      if (useBridge) {
        const session = bridgeFactory({ root: bridgeRoot, sessionId: path.basename(target) || String(Date.now()), generation: 1 });
        try {
          await session.init();
          await session.sendCommand('start', { signal });
          bridgeSession = session;
          bridgePollTimer = setInterval(async () => {
            if (!bridgeSession || bridgeSession !== session) return;
            try { await session.renewLease(); } catch {}
            const hb = await session.readHeartbeat();
            if (hb?.stale) {
              bridgeHeartbeat = hb;
              if (!bridgeLostWarned) { bridgeLostWarned = true; pushBridgeWarning('RECORDER_BRIDGE_LOST'); }
            } else if (hb) {
              bridgeHeartbeat = hb;
            }
          }, 1000);
        } catch (err) {
          stopBridgePolling();
          if (bridgeMode === 'required') {
            worker?.shutdown();
            await worker?.exited;
            setStatus('failed', 0);
            throw recorderError('RECORDER_BRIDGE_UNAVAILABLE', err.message || recorderMessage('RECORDER_BRIDGE_UNAVAILABLE'), err);
          }
          bridgeLostWarned = true;
          pushBridgeWarning('RECORDER_BRIDGE_LOST');
        }
      }
      return { status, elapsedMs: elapsedMs() };
    }),
    pause: () => serial(async () => {
      assertNotAborted();
      if (inFlightTransition) await inFlightTransition;
      const currentHealth = health();
      if (currentHealth.state === 'stale') throw recorderError(currentHealth.code, currentHealth.message);
      if (status !== 'recording') throw new Error('Recorder is not recording');
      await transition('pause', { interim: 'pausing', final: 'paused', ackTimeoutMs: 5000, completeTimeoutMs: 15000 });
      if (bridgeSession) {
        try { await bridgeSession.sendCommand('pause', { signal }); }
        catch { if (!bridgeLostWarned) { bridgeLostWarned = true; pushBridgeWarning('RECORDER_BRIDGE_LOST'); } }
      }
      return { status, elapsedMs: elapsedMs() };
    }),
    resume: () => serial(async () => {
      assertNotAborted();
      if (inFlightTransition) await inFlightTransition;
      const currentHealth = health();
      if (currentHealth.state === 'stale') throw recorderError(currentHealth.code, currentHealth.message);
      if (status !== 'paused') throw new Error('Recorder is not paused');
      await transition('resume', { interim: 'resuming', final: 'recording', ackTimeoutMs: 5000, completeTimeoutMs: 15000 });
      if (bridgeSession) {
        try { await bridgeSession.sendCommand('resume', { signal }); }
        catch { if (!bridgeLostWarned) { bridgeLostWarned = true; pushBridgeWarning('RECORDER_BRIDGE_LOST'); } }
      }
      return { status, elapsedMs: elapsedMs() };
    }),
    stop: (options = {}) => serial(async () => {
      if (result) return result;
      if (!worker) throw new Error('Recorder has not started');
      stopBridgePolling();
      let failure;
      if (['starting', 'recording', 'pausing', 'paused', 'resuming'].includes(status)) {
        setStatus('stopping', elapsedMs());
        try {
          await transition('stop', {
            interim: 'stopping',
            final: 'stopped',
            ackTimeoutMs: 5000,
            completeTimeoutMs: 15000,
            onAccepted: options.onAccepted,
          });
        } catch (err) { failure = err; }
      }
      worker.shutdown();
      const exit = await worker.exited;
      const sidecarFailure = exit.stderr || exit.failure?.message || failure?.message || recorderFailure?.message ||
        (exit.code === 0 ? undefined : 'Sidecar exited (' + (exit.signal || exit.code) + ')');
      try {
        const finalized = await finalizeRecording(directory, { sidecarFailure });
        if (bridgeSession) {
          const activeSess = bridgeSession;
          bridgeSession = null;
          try {
            await activeSess.sendCommand('stop', { ackTimeoutMs: 8000 });
            const { result: remoteRes, wavPath } = await activeSess.waitForResult({ timeoutMs: 30000 });
            const reconciled = await reconcileEndpointTrack({
              meetingDir: directory,
              sourceWavPath: wavPath,
              sessionId: activeSess.sessionId,
              generation: activeSess.generation,
              expectedElapsedMs: finalized.elapsedMs,
              localStartedAtUtc,
              remoteStartedAtUtc: remoteRes?.startedAtUtc || null,
              expectedSha256: remoteRes?.sha256 || null,
            });
            const sysTrack = { id: 'system', label: '系统声音', path: reconciled.path };
            const rest = (finalized.tracks || []).filter(t => t.id !== 'system');
            finalized.tracks = [...rest, sysTrack];
            for (const code of reconciled.warnings) pushBridgeWarning(code);
          } catch (err) {
            pushBridgeWarning('RECORDER_BRIDGE_LOST');
            finalized.bridgeIncomplete = true;
            if (activeBridgeMode === 'required') {
              throw recorderError('RECORDER_BRIDGE_LOST', recorderMessage('RECORDER_BRIDGE_LOST'), err);
            }
          }
        }
        if (bridgeWarnings.length) {
          finalized.warnings = [...(finalized.warnings || []), ...bridgeWarnings];
        }
        return saveResult(finalized);
      }
      catch (err) {
        const code = err.code === 'RECORDER_NO_TRACKS' ? err.code
          : recorderFailure?.code && recorderFailure.code !== 'RECORDER_EXIT' ? recorderFailure.code : 'RECORDER_FINALIZE';
        recorderFailure = { code, message: recorderFailure?.message || sidecarFailure || err.message };
        setStatus('failed', committedElapsedMs ?? 0);
        if (err.code === 'RECORDER_NO_TRACKS') throw err;
        throw recorderError('RECORDER_FINALIZE', sidecarFailure || err.message, err);
      }
    }),
    recover: (dir) => serial(async () => {
      if (active()) throw new Error('Recorder is still active');
      return recoverRecording(dir);
    }),
    elapsedMs,
    // Stale is a public health overlay, not permission to start another owner or repair files.
    get active() { return active(); },
    get status() { return health().state === 'stale' ? 'stale' : status; },
    get health() { return health(); },
  };
}
