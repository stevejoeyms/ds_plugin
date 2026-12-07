import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { recorderMessage } from './recorder-errors.js';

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
  const complete = checkpoint.status === 'stopped' && checkpoint.reason === 'stop' &&
    !sidecarFailure && tracks.length === descriptors.length;
  if (!complete) diagnostics.push('Salvaged from ' + checkpoint.status + ' checkpoint (' + checkpoint.reason + ')');
  return { tracks, elapsedMs: checkpoint.elapsedMs, status: complete ? 'stopped' : 'recovered', manifestPath,
    timeline: checkpoint.timeline, diagnostics };
}

export async function recoverRecording(dir) {
  return finalizeRecording(dir);
}

function spawnRecorder(directory) {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const exe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', script], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, MEETING_RECORDER_DIRECTORY: directory },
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
          const diskWarn = state.warnings.find(w => w.code === 'RECORDER_DISK_LOW');
          const err = Object.assign(
            recorderError(diskWarn ? 'RECORDER_DISK_LOW' : 'RECORDER_EXIT', diskWarn?.message || 'Recorder remained paused'),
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
          if (value.type === 'endpoint-mismatch' && state.warnings.length < 20 &&
            !state.warnings.some(item => item.code === 'RECORDER_ENDPOINT_MISMATCH')) {
            state.warnings.push({ code: 'RECORDER_ENDPOINT_MISMATCH', message: recorderMessage('RECORDER_ENDPOINT_MISMATCH') });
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
export function createRecorder({ signal, spawnSidecar = spawnRecorder, now = () => performance.now(), onStatus } = {}) {
  let status = 'idle', directory, worker, previousMs = 0, startedAt, result, recorderFailure;
  let lastHeartbeatAt, awaitingHeartbeatSince, committedElapsedMs;
  let queue = Promise.resolve();
  let transitionEpoch = 0, inFlightTransition = null;
  const active = () => ['starting', 'recording', 'pausing', 'paused', 'resuming', 'stopping'].includes(status);
  function health(at = now()) {
    const lastHeartbeatAgeMs = lastHeartbeatAt === undefined ? null : Math.max(0, at - lastHeartbeatAt);
    const awaitingAge = at - (awaitingHeartbeatSince ?? at);
    const capturing = status === 'recording' || status === 'paused';
    const stale = capturing && (lastHeartbeatAgeMs ?? awaitingAge) >= heartbeatTimeoutMs;
    return {
      state: stale ? 'stale' : capturing ? 'healthy' : status,
      code: stale ? 'RECORDER_HEARTBEAT_STALE' : recorderFailure?.code ?? null,
      message: stale ? recorderMessage('RECORDER_HEARTBEAT_STALE') : recorderFailure?.message ?? null,
      lastHeartbeatAgeMs, committedElapsedMs: committedElapsedMs ?? null,
      // Optional sidecar telemetry (levels, disk headroom, per-track device state).
      telemetry: worker?.telemetry ?? null,
      warnings: worker?.warnings ?? [],
      events: worker?.events ?? [],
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
  const abort = () => worker?.shutdown();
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
    start: (dir) => serial(async () => {
      assertNotAborted();
      if (active()) throw new Error('Recorder already active');
      if (spawnSidecar === spawnRecorder && process.platform !== 'win32') throw recorderError('RECORDER_PLATFORM', 'Windows is required for WASAPI recording');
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
      setStatus('starting', 0);
      let current;
      try {
        current = worker = sidecar(spawnSidecar(directory), ms => {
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
          recorderFailure = exit.fault ? { ...exit.fault } : { code: 'RECORDER_EXIT', message: exit.stderr || exit.failure?.message ||
            'Windows recorder exited unexpectedly (' + (exit.signal || exit.code) + ')' };
          setStatus('failed', committedElapsedMs ?? 0);
        }
      });
      await transition('start', { interim: null, final: 'recording', ackTimeoutMs: 30000, completeTimeoutMs: 30000 });
      awaitingHeartbeatSince = now();
      return { status, elapsedMs: elapsedMs() };
    }),
    pause: () => serial(async () => {
      assertNotAborted();
      if (inFlightTransition) await inFlightTransition;
      const currentHealth = health();
      if (currentHealth.state === 'stale') throw recorderError(currentHealth.code, currentHealth.message);
      if (status !== 'recording') throw new Error('Recorder is not recording');
      await transition('pause', { interim: 'pausing', final: 'paused', ackTimeoutMs: 5000, completeTimeoutMs: 15000 });
      return { status, elapsedMs: elapsedMs() };
    }),
    resume: () => serial(async () => {
      assertNotAborted();
      if (inFlightTransition) await inFlightTransition;
      const currentHealth = health();
      if (currentHealth.state === 'stale') throw recorderError(currentHealth.code, currentHealth.message);
      if (status !== 'paused') throw new Error('Recorder is not paused');
      await transition('resume', { interim: 'resuming', final: 'recording', ackTimeoutMs: 5000, completeTimeoutMs: 15000 });
      return { status, elapsedMs: elapsedMs() };
    }),
    stop: (options = {}) => serial(async () => {
      if (result) return result;
      if (!worker) throw new Error('Recorder has not started');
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
      try { return saveResult(await finalizeRecording(directory, { sidecarFailure })); }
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
