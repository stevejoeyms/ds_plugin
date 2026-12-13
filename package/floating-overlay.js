import { randomUUID } from 'node:crypto';
import { launchFloatingOverlay } from './floating-overlay-build.js';
import { validId as id } from './store.js';

const VERSION = 1;
// The shared limit includes the delimiter (and CR when present).
const MAX_FRAME = 32768;
const MAX_NOTE = 2000;
const MAX_OPERATIONS = 1024;
const activeStatuses = new Set(['starting', 'recording', 'pausing', 'paused', 'resuming', 'stopping']);
const actions = new Set(['start', 'pause', 'resume', 'stop', 'note', 'open_meeting']);
const finite = value => Number.isFinite(value) ? value : null;
const boundedText = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
const encode = value => JSON.stringify(value) + '\n';

function readFrames(onFrame) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const frame = Buffer.allocUnsafe(MAX_FRAME - 1);
  let length = 0, discard = false;
  return chunk => {
    if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk);
    for (let offset = 0; offset < chunk.length;) {
      const newline = chunk.indexOf(10, offset);
      const end = newline < 0 ? chunk.length : newline;
      if (!discard) {
        const n = end - offset;
        if (n + length > frame.length) discard = true;
        else { chunk.copy(frame, length, offset, end); length += n; }
      }
      if (newline < 0) break;
      let value;
      if (!discard && length) {
        try { value = JSON.parse(decoder.decode(frame.subarray(0, length))); } catch { /* ignore malformed frames */ }
      }
      length = 0;
      discard = false;
      offset = newline + 1;
      if (value !== undefined) onFrame(value);
    }
  };
}

function stateFrame(raw, session, seq) {
  const meetingId = id(raw.meetingId) ? raw.meetingId : null;
  const state = {
    v: VERSION, type: 'state', sessionId: session.id, seq, meetingId,
    status: boundedText(raw.status, 64) || 'idle', elapsedMs: Math.max(0, finite(raw.elapsedMs) ?? 0),
    clockFrozen: raw.clockFrozen === true, recordingHealth: boundedText(raw.recordingHealth, 32) || (raw.clockFrozen === true ? 'stale' : 'idle'), notes: [],
    telemetry: {
      micDb: finite(raw.telemetry?.micDb), sysDb: finite(raw.telemetry?.sysDb), diskFreeMb: finite(raw.telemetry?.diskFreeMb),
    },
    warning: boundedText(raw.warning, 512), padOpen: meetingId !== null && session.padMeetingId === meetingId,
  };
  // A new note frame must not be delayed or lost just because older history is large.
  // Keep the newest suffix, checking actual encoded bytes (including JSON escapes).
  let bytes = Buffer.byteLength(encode(state));
  const notes = Array.isArray(raw.notes) ? raw.notes : [];
  for (let i = notes.length - 1; i >= Math.max(0, notes.length - 100); i--) {
    const note = notes[i];
    if (!id(note?.id)) continue;
    const item = { id: note.id, tsMs: finite(note.tsMs), text: boundedText(note.text, MAX_NOTE) };
    const size = Buffer.byteLength(JSON.stringify(item)) + (state.notes.length ? 1 : 0);
    if (bytes + size > MAX_FRAME) break;
    bytes += size;
    state.notes.push(item);
  }
  state.notes.reverse();
  return state;
}

function validAction(msg) {
  if (!id(msg.sessionId) || !id(msg.opId) || (msg.meetingId !== null && !id(msg.meetingId)) || !actions.has(msg.action)) return false;
  const note = msg.action === 'note';
  if (Object.keys(msg).length !== (note ? 7 : 6)) return false;
  // JSON can encode unpaired UTF-16 surrogates even when the wire bytes are valid UTF-8.
  return !note || (typeof msg.text === 'string' && msg.text.length <= MAX_NOTE && !!msg.text.trim() &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|[\uD800-\uDFFF]/u.test(msg.text));
}

const failure = Object.freeze({
  launch: '无法启动 Windows 桌面浮窗。', timeout: 'Windows 桌面浮窗未能就绪。',
  connection: 'Windows 桌面浮窗连接已中断。', state: '无法同步 Windows 桌面浮窗。',
  scope: '会议已切换，请在当前录音中操作。', session: '浮窗会话已失效。',
  conflict: '操作编号已用于不同请求。', full: '浮窗操作过多，请收回后重新打开。',
  action: '操作失败，请检查当前录音状态后重试。',
  openMeeting: '当前宿主无法唤起会议，请从 DSH 主窗进入会议工作台。',
});

export function createFloatingOverlay({
  service, signal, profileName, platform = process.platform, dataDir, startChild = launchFloatingOverlay,
  heartbeatMs = 500, launchTimeoutMs = 35000, readyTimeoutMs = 6000, shutdownMs = 1000,
  maxOperations = MAX_OPERATIONS,
} = {}) {
  const operationLimit = Number.isSafeInteger(maxOperations) ? Math.min(MAX_OPERATIONS, Math.max(1, maxOperations)) : MAX_OPERATIONS;
  const supported = platform === 'win32' && profileName === 'desktop' && typeof service?.desktopPinSnapshot === 'function' &&
    typeof service?.subscribeDesktopPin === 'function' && typeof service?.dispatchDesktopPin === 'function';
  let disposed = false, current = null, phase = supported ? 'closed' : 'unavailable', error;
  const status = () => ({ supported, available: supported && !disposed, ready: phase === 'ready', phase, ...(error ? { error } : {}) });
  const isCurrent = session => current === session && !session.closing;

  function finish(session) {
    if (current !== session) return;
    current = null;
    clearTimeout(session.killTimer);
    session.onCleanup?.();
    session.retired();
  }

  function send(session, value) {
    const input = session.child?.stdin;
    const frame = encode(value);
    if (!input || input.destroyed || input.writableEnded || Buffer.byteLength(frame) > MAX_FRAME ||
        (input.writableLength ?? 0) >= MAX_FRAME * 4) return false;
    try { input.write(frame, 'utf8'); return true; }
    catch { return false; }
  }

  function stopChild(session) {
    if (!session.child || session.killTimer) return;
    send(session, { v: VERSION, type: 'quit' });
    try { session.child.stdin?.end(); } catch { /* timed kill still runs */ }
    if (current !== session) return;
    session.killTimer = setTimeout(() => {
      try { session.child.kill?.(); } catch { /* a concurrent exit can race with kill */ }
    }, shutdownMs);
    session.killTimer.unref?.();
  }

  function retire(session, next, diagnostic) {
    if (!isCurrent(session)) return;
    session.closing = true;
    phase = next;
    error = diagnostic;
    session.controller.abort();
    clearTimeout(session.launchTimer);
    clearTimeout(session.readyTimer);
    clearInterval(session.heartbeat);
    try { session.unsubscribe?.(); } catch { /* clean up the child even if the service is disposed */ }
    session.operations.clear();
    session.opened(status());
    stopChild(session);
  }

  function sendAck(session, opId, ok, error = null) {
    if (isCurrent(session) && !send(session, { v: VERSION, type: 'ack', opId, ok, error }))
      retire(session, 'failed', failure.connection);
  }

  function publish(session) {
    if (!isCurrent(session) || !session.handshake) return;
    session.queued = true;
    if (session.publishing) return;
    session.publishing = true;
    void (async () => {
      try {
        while (isCurrent(session) && session.queued) {
          session.queued = false;
          const raw = await service.desktopPinSnapshot();
          if (!isCurrent(session)) break;
          if (!raw || typeof raw !== 'object') throw Error('Missing desktop pin snapshot');
          const state = stateFrame(raw, session, ++session.seq);
          session.state = state;
          if (!send(session, state)) { retire(session, 'failed', failure.connection); break; }
          if (isCurrent(session) && phase === 'opening') {
            clearTimeout(session.readyTimer);
            phase = 'ready';
            session.opened(status());
          }
        }
      } catch { retire(session, 'failed', failure.state); }
      finally { session.publishing = false; }
    })();
  }

  function receive(session, msg) {
    if (!isCurrent(session) || !msg || typeof msg !== 'object' || Array.isArray(msg) || msg.v !== VERSION) return;
    if (msg.type === 'closed' && Object.keys(msg).length === 2) { retire(session, 'closed'); return; }
    if (msg.type === 'ready' && Object.keys(msg).length === 2 && !session.handshake) {
      session.handshake = true;
      try {
        session.unsubscribe = service.subscribeDesktopPin(() => publish(session));
        session.heartbeat = setInterval(() => {
          if (activeStatuses.has(session.state?.status)) publish(session);
        }, heartbeatMs);
        session.heartbeat.unref?.();
        publish(session);
      } catch { retire(session, 'failed', failure.state); }
      return;
    }
    if (phase !== 'ready' || msg.type !== 'action') return;
    if (!validAction(msg)) {
      if (msg.sessionId === session.id && id(msg.opId)) sendAck(session, msg.opId, false, failure.action);
      return;
    }
    const { action, meetingId, opId, text } = msg;
    if (msg.sessionId !== session.id) { sendAck(session, opId, false, failure.session); return; }
    const signature = JSON.stringify([meetingId, action, text]);
    const prior = session.operations.get(opId);
    if (prior) {
      if (signature !== prior.signature) sendAck(session, opId, false, failure.conflict);
      else if (prior.result) sendAck(session, opId, ...prior.result);
      // In-flight replays share the single pending completion and resulting ACK.
      return;
    }
    if (session.operations.size >= operationLimit) { sendAck(session, opId, false, failure.full); return; }
    const entry = { signature, result: null };
    session.operations.set(opId, entry);
    const complete = (ok, error) => { entry.result = [ok, error]; sendAck(session, opId, ok, error); };
    const currentState = session.state;
    if (meetingId !== currentState.meetingId || (meetingId === null && (action !== 'start' || currentState.status !== 'idle'))) {
      complete(false, failure.scope);
      return;
    }
    // The meeting service is authoritative: it rechecks target/transition at mutation time.
    void (async () => {
      const actionError = action === 'open_meeting' ? failure.openMeeting : failure.action;
      let result;
      try { result = await service.dispatchDesktopPin({ action, meetingId, opId, ...(action === 'note' ? { text } : {}) }); }
      catch { complete(false, actionError); return; }
      if (result === false || result?.ok === false) complete(false, actionError);
      else complete(true, null);
    })();
  }

  async function launch(session) {
    try {
      if (!isCurrent(session)) { finish(session); return; }
      session.launchTimer = setTimeout(() => retire(session, 'failed', failure.timeout), launchTimeoutMs);
      session.launchTimer.unref?.();
      const child = await startChild({ dataDir, signal: session.controller.signal, profileName });
      clearTimeout(session.launchTimer);
      session.launchTimer = undefined;
      if (!child?.on) throw Error('Missing desktop overlay child');
      session.child = child;
      const onExit = () => { retire(session, 'failed', failure.connection); finish(session); };
      const onError = () => {
        retire(session, 'failed', failure.connection);
        if (child.pid == null) finish(session); // spawn failed before a process existed
      };
      const onEnd = () => retire(session, 'failed', failure.connection);
      const onData = readFrames(msg => receive(session, msg));
      child.on('error', onError);
      child.once('exit', onExit);
      child.once('close', onExit);
      child.stdout?.on('end', onEnd);
      child.stdout?.on('error', onEnd);
      child.stdout?.on('close', onEnd);
      child.stdin?.on('error', onEnd);
      child.stdin?.on('close', onEnd);
      child.stderr?.on('error', onEnd);
      child.stderr?.resume(); // Never log private IPC or helper stderr.
      session.onCleanup = () => child.stdout?.off('data', onData);
      if (child.exitCode != null || child.signalCode != null) { onExit(); return; }
      if (!child.stdin || !child.stdout || child.stdout.readableEnded || child.stdout.destroyed || child.stdin.destroyed) {
        retire(session, 'failed', failure.connection);
      }
      if (session.closing) { stopChild(session); return; }
      session.readyTimer = setTimeout(() => retire(session, 'failed', failure.timeout), readyTimeoutMs);
      child.stdout.on('data', onData);
    } catch {
      retire(session, 'failed', failure.launch);
      if (!session.child) finish(session);
    }
  }

  function open({ padMeetingId } = {}) {
    if (!supported || disposed) return Promise.resolve(status());
    if (current?.closing) return current.retirement.then(() => open({ padMeetingId }));
    if (current) {
      if (id(padMeetingId) && current.padMeetingId !== padMeetingId) {
        current.padMeetingId = padMeetingId;
        publish(current);
      }
      return current.openPromise;
    }
    const session = { id: randomUUID(), controller: new AbortController(), seq: 0, operations: new Map(),
      padMeetingId: id(padMeetingId) ? padMeetingId : null };
    session.openPromise = new Promise(resolve => { session.opened = resolve; });
    session.retirement = new Promise(resolve => { session.retired = resolve; });
    current = session;
    phase = 'opening';
    error = undefined;
    void launch(session);
    return session.openPromise;
  }

  function requestReturn() {
    if (current && isCurrent(current)) {
      if (phase === 'opening') retire(current, 'closed');
      else if (!send(current, { v: VERSION, type: 'return' })) retire(current, 'failed', failure.connection);
    }
    return Promise.resolve(status());
  }

  function close() {
    if (disposed) return;
    disposed = true;
    signal?.removeEventListener('abort', close);
    if (current) retire(current, 'closed');
    phase = supported ? 'closed' : 'unavailable';
    error = undefined;
  }

  if (signal?.aborted) close();
  else signal?.addEventListener('abort', close, { once: true });
  return { status, open, requestReturn, close };
}
