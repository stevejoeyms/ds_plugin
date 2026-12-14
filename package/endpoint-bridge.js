import * as fs from 'node:fs/promises';
import path from 'node:path';

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('Aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason || new Error('Aborted')); }, { once: true });
  });
}

async function withDeadline(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Bridge timeout (${label})`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, filePath);
}

async function readJsonSafe(filePath, timeoutMs = 1500) {
  const raw = await withDeadline(fs.readFile(filePath, 'utf8'), timeoutMs, 'readJson');
  return JSON.parse(raw);
}

export async function probeBridgeAvailability(root, { staleMs = 15000, timeoutMs = 1500 } = {}) {
  if (!root || typeof root !== 'string') return { available: false, reason: 'no_root' };
  const availPath = path.join(root, 'availability.json');
  try {
    const data = await readJsonSafe(availPath, timeoutMs);
    const updatedMs = Date.parse(data?.updatedAtUtc || '');
    if (!Number.isFinite(updatedMs)) return { available: false, reason: 'invalid_availability' };
    const ageMs = Date.now() - updatedMs;
    if (ageMs > staleMs) return { available: false, reason: 'stale_availability', ageMs };
    return {
      available: true,
      endpointName: typeof data.endpointName === 'string' ? data.endpointName : '本机伴侣',
      companionId: typeof data.companionId === 'string' ? data.companionId : '',
      capabilities: Array.isArray(data.capabilities) ? data.capabilities : ['wasapi-loopback'],
      ageMs,
    };
  } catch (err) {
    return { available: false, reason: err?.code || 'unreachable' };
  }
}

export function createBridgeSession({
  root,
  sessionId,
  generation = 1,
  leaseMs = 30000,
  staleMs = 8000,
  ioTimeoutMs = 2000,
}) {
  const sessionDir = path.join(root, 'sessions', sessionId);
  const commandsDir = path.join(sessionDir, 'commands');
  const acksDir = path.join(sessionDir, 'acknowledgments');
  const requestPath = path.join(sessionDir, 'request.json');
  const heartbeatPath = path.join(sessionDir, 'heartbeat.json');
  const resultPath = path.join(sessionDir, 'result.json');
  const wavPath = path.join(sessionDir, 'system-playback.wav');

  let sequence = 0;
  let lastAcceptedHeartbeatSeq = -1;
  let lastHealthyHeartbeatAt = Date.now();
  let closed = false;

  async function init() {
    await withDeadline(fs.mkdir(commandsDir, { recursive: true }), ioTimeoutMs, 'mkdir-commands');
    await withDeadline(fs.mkdir(acksDir, { recursive: true }), ioTimeoutMs, 'mkdir-acks');
    await withDeadline(writeJsonAtomic(requestPath, {
      version: 1,
      sessionId,
      generation,
      leaseMs,
      leaseExpiresAtUtc: new Date(Date.now() + leaseMs).toISOString(),
      createdAtUtc: new Date().toISOString(),
    }), ioTimeoutMs, 'write-request');
  }

  async function renewLease() {
    if (closed) return;
    await withDeadline(writeJsonAtomic(requestPath, {
      version: 1,
      sessionId,
      generation,
      leaseMs,
      leaseExpiresAtUtc: new Date(Date.now() + leaseMs).toISOString(),
    }), ioTimeoutMs, 'renew-lease');
  }

  async function sendCommand(operation, { ackTimeoutMs = 5000, pollMs = 150, signal } = {}) {
    sequence += 1;
    const seq = sequence;
    const tag = String(seq).padStart(6, '0');
    const cmdFile = path.join(commandsDir, `${tag}-${operation}.json`);
    const ackFile = path.join(acksDir, `${tag}.json`);
    const issuedAtMs = Date.now();
    await withDeadline(writeJsonAtomic(cmdFile, {
      version: 1,
      sessionId,
      generation,
      sequence: seq,
      operation,
      issuedAtUtc: new Date(issuedAtMs).toISOString(),
    }), ioTimeoutMs, `cmd-${operation}`);

    const deadline = issuedAtMs + ackTimeoutMs;
    while (Date.now() <= deadline) {
      try {
        const ack = await readJsonSafe(ackFile, ioTimeoutMs);
        if (ack?.sessionId === sessionId && ack?.generation === generation && ack?.sequence === seq) {
          if (ack.accepted === false) {
            throw new Error(`Endpoint companion rejected ${operation}: ${ack.reason || 'rejected'}`);
          }
          const rttMs = Math.max(0, Date.now() - issuedAtMs);
          return { ...ack, rttMs };
        }
      } catch { /* wait for ack */ }
      await sleep(pollMs, signal);
    }
    throw new Error(`Endpoint companion did not acknowledge ${operation}`);
  }

  async function readHeartbeat() {
    const nowMs = Date.now();
    try {
      const hb = await readJsonSafe(heartbeatPath, ioTimeoutMs);
      if (hb?.sessionId !== sessionId || hb?.generation !== generation) {
        if (nowMs - lastHealthyHeartbeatAt > staleMs) return { stale: true, ageMs: nowMs - lastHealthyHeartbeatAt, reason: 'mismatch' };
        return null;
      }
      const seq = Number(hb.sequence);
      if (Number.isFinite(seq) && seq < lastAcceptedHeartbeatSeq) {
        if (nowMs - lastHealthyHeartbeatAt > staleMs) return { stale: true, ageMs: nowMs - lastHealthyHeartbeatAt, reason: 'out_of_order' };
        return null;
      }
      const updatedMs = Date.parse(hb.updatedAtUtc || '');
      if (Number.isFinite(updatedMs) && (nowMs - updatedMs) > staleMs) {
        return { stale: true, ageMs: nowMs - updatedMs, reason: 'expired' };
      }
      if (Number.isFinite(seq)) lastAcceptedHeartbeatSeq = seq;
      lastHealthyHeartbeatAt = nowMs;
      return {
        stale: false,
        state: hb.state || 'recording',
        committedElapsedMs: Number(hb.committedElapsedMs) || 0,
        sysRms: Number(hb.sysRms) || 0,
        sysSilentMs: Number(hb.sysSilentMs) || 0,
        capturedFrames: Number(hb.capturedFrames) || 0,
        diskFreeMb: Number.isFinite(hb.diskFreeMb) ? hb.diskFreeMb : undefined,
      };
    } catch {
      if (nowMs - lastHealthyHeartbeatAt > staleMs) {
        return { stale: true, ageMs: nowMs - lastHealthyHeartbeatAt, reason: 'unreachable' };
      }
      return null;
    }
  }

  async function waitForResult({ timeoutMs = 30000, pollMs = 200, signal } = {}) {
    closed = true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      try {
        const res = await readJsonSafe(resultPath, ioTimeoutMs);
        if (res?.sessionId === sessionId && res?.generation === generation) {
          const wavStat = await withDeadline(fs.lstat(wavPath), ioTimeoutMs, 'stat-wav');
          if (wavStat.isFile() && wavStat.size >= 44) {
            return { result: res, wavPath };
          }
        }
      } catch { /* wait for companion flush */ }
      await sleep(pollMs, signal);
    }
    throw new Error('Timed out waiting for endpoint audio result');
  }

  return {
    sessionId,
    generation,
    sessionDir,
    wavPath,
    init,
    renewLease,
    sendCommand,
    readHeartbeat,
    waitForResult,
  };
}
