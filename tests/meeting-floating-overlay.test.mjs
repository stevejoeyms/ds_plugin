import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate as tick, setTimeout as wait } from 'node:timers/promises';
import { createFloatingOverlay } from '../plugins/meeting-workspace/floating-overlay.js';

const limit = 32768;
const uuid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
const state = (meetingId = '00000000-0000-0000-0000-000000000001') => ({
  meetingId, status: meetingId ? 'recording' : 'idle', elapsedMs: 1234, clockFrozen: !meetingId,
  notes: [{ id: '00000000-0000-0000-0000-000000000010', tsMs: 1000, text: '中文速记' }],
  telemetry: { micDb: -12, sysDb: -24, diskFreeMb: 10000 }, warning: '双轨录制',
});
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  child.stderr = new PassThrough();
  child.frames = [];
  child.wire = [];
  child.stdin.on('data', frame => {
    child.wire.push(Buffer.from(frame));
    child.frames.push(JSON.parse(frame.toString('utf8')));
  });
  child.exits = 0;
  child.kill = () => { child.exits++; child.emit('exit', 1); return true; };
  child.send = message => child.stdout.write(`${JSON.stringify({ v: 1, ...message })}\n`);
  return child;
}
function harness(t, options = {}) {
  let snapshot = state();
  const listeners = new Set(), actions = [], children = [];
  const controller = new AbortController();
  const service = {
    desktopPinSnapshot: () => snapshot,
    subscribeDesktopPin(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async dispatchDesktopPin(action) { actions.push(action); return options.dispatch?.(action); },
  };
  const overlay = createFloatingOverlay({
    platform: 'win32', profileName: 'desktop', dataDir: 'synthetic', signal: controller.signal, service,
    startChild: () => { const child = fakeChild(); children.push(child); return child; },
    shutdownMs: 5, ...options,
  });
  t.after(() => overlay.close());
  return { overlay, actions, children, listeners, controller, service, update(next) {
    snapshot = next;
    for (const listener of listeners) listener();
  }, async open(options) {
    const pending = overlay.open(options);
    await tick();
    const child = children.at(-1);
    child.send({ type: 'ready' });
    assert.equal((await pending).phase, 'ready');
    return child;
  } };
}
const makeAction = (child, fields = {}) => ({
  type: 'action', sessionId: child.frames.find(frame => frame.type === 'state').sessionId,
  meetingId: '00000000-0000-0000-0000-000000000001', action: 'note', opId: '00000000-0000-0000-0000-000000000021', text: '讨论中文', ...fields,
});
const acks = child => child.frames.filter(x => x.type === 'ack');

test('only one async launch; readiness waits for visible handshake and publishes bounded state', async t => {
  const child = fakeChild(), launch = deferred();
  let starts = 0;
  const { overlay, update, listeners } = harness(t, { startChild: () => { starts++; return launch.promise; } });
  update({ ...state(), notes: Array.from({ length: 100 }, (_, i) => ({ id: uuid(100 + i), tsMs: i, text: '\\中文'.repeat(1800) })) });
  const first = overlay.open({ padMeetingId: '00000000-0000-0000-0000-000000000001' });
  const second = overlay.open({ padMeetingId: '00000000-0000-0000-0000-000000000001' });
  assert.equal(overlay.status().phase, 'opening');
  launch.resolve(child);
  await tick();
  assert.equal(starts, 1);
  assert.deepEqual(child.frames, []);
  child.stdout.write(Buffer.from('{"v":1,"type":"re'));
  child.stdout.write(Buffer.from('ady"}\r\n'));
  assert.equal((await first).phase, 'ready');
  assert.equal((await second).phase, 'ready');
  assert.equal(listeners.size, 1);
  const initial = child.frames.at(-1);
  assert.equal(initial.seq, 1);
  assert.equal(initial.padOpen, true);
  assert.equal(initial.notes.at(-1).id, uuid(199));
  assert.ok(child.wire[0].length <= limit);
  assert.deepEqual(initial.telemetry, state().telemetry);
  update(state('00000000-0000-0000-0000-000000000002'));
  await tick();
  assert.equal(child.frames.at(-1).seq, 2);
  assert.equal(child.frames.at(-1).meetingId, '00000000-0000-0000-0000-000000000002');
  assert.equal(child.frames.at(-1).padOpen, false);
});

test('strict UTF-8 line framing recovers after invalid, oversized, and split frames', async t => {
  const { actions, open } = harness(t);
  const child = await open();
  const action = makeAction(child);
  const frame = Buffer.from(JSON.stringify({ v: 1, ...action }) + '\n');
  const chinese = frame.indexOf(Buffer.from('讨'));
  child.stdout.write(Buffer.from(JSON.stringify({ v: 1, ...action, unknown: 'ignored?' }) + '\n'));
  const malformed = Buffer.from(frame);
  malformed[chinese] = 0xff;
  child.stdout.write(malformed);
  child.stdout.write(Buffer.alloc(limit, 0x20));
  child.stdout.write(frame); // trailing JSON belongs to the oversized frame and must not run
  child.stdout.write(Buffer.concat([Buffer.from('{incorrect}\n'), frame.subarray(0, chinese + 1)]));
  // The valid line is exactly the wire cap; includes newline, and the split bisects a UTF-8 character.
  child.stdout.write(frame.subarray(chinese + 1, -1));
  child.stdout.write(Buffer.alloc(limit - frame.length, 0x20));
  child.stdout.write(Buffer.from('\n'));
  await tick();
  assert.deepEqual(actions, [{ meetingId: action.meetingId, opId: action.opId, action: 'note', text: action.text }]);
  assert.equal(acks(child).filter(x => x.ok).length, 1);
});

test('same-key in-flight duplicates coalesce, finished failures replay, and payload changes fail', async t => {
  const commit = deferred();
  const { actions, open, update } = harness(t, { dispatch: async () => {
    await commit.promise;
    throw new Error('raw path C:\\secret\\note.txt');
  } });
  const child = await open();
  const action = makeAction(child);
  child.send(action);
  child.send(action);
  child.send({ ...action, text: '不同载荷' });
  await tick();
  assert.equal(actions.length, 1);
  const conflict = acks(child).at(-1);
  assert.equal(conflict.ok, false);
  commit.resolve();
  await tick();
  const failure = acks(child).at(-1);
  assert.equal(failure.ok, false);
  assert.notDeepEqual(failure, conflict);
  assert.doesNotMatch(failure.error, /secret|note\.txt/);
  update(state('00000000-0000-0000-0000-000000000002'));
  await tick();
  child.send(action);
  assert.deepEqual(acks(child).at(-1), failure);
  child.send({ ...action, opId: '00000000-0000-0000-0000-000000000024' });
  await tick();
  assert.equal(acks(child).at(-1).ok, false);
  assert.equal(actions.length, 1);
});

test('bounded replay table refuses new keys at capacity without forgetting old ones', async t => {
  const { actions, open } = harness(t, { maxOperations: 2 });
  const child = await open();
  const action = makeAction(child);
  for (const opId of ['00000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000022', '00000000-0000-0000-0000-000000000023', '00000000-0000-0000-0000-000000000021']) {
    child.send({ ...action, opId });
    await tick();
  }
  assert.deepEqual(actions.map(x => x.opId), ['00000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000022']);
  assert.deepEqual(acks(child).map(x => x.ok), [true, true, false, true]);
});

test('only idle start can target a null meeting; wrong state/scope/version and whitespace note do not dispatch', async t => {
  const { open, actions, update } = harness(t);
  update(state(null));
  const child = await open({ padMeetingId: '00000000-0000-0000-0000-000000000001' });
  assert.equal(child.frames[0].padOpen, false);
  const action = makeAction(child);
  child.send({ ...action, meetingId: null, opId: uuid(30) });
  child.send({ ...action, action: 'start', text: undefined, opId: uuid(31) });
  child.send({ ...action, action: 'start', meetingId: null, text: undefined, v: 2 });
  child.send({ ...action, action: 'start', meetingId: null, text: undefined });
  await tick();
  update(state());
  await tick();
  child.send({ ...action, opId: '00000000-0000-0000-0000-000000000025', text: '  \t' });
  await tick();
  assert.deepEqual(actions, [{ meetingId: null, opId: action.opId, action: 'start' }]);
});

test('recording telemetry refreshes by heartbeat while events use monotonically increasing snapshots', async t => {
  const { open, service, listeners } = harness(t, { heartbeatMs: 10 });
  let samples = 0;
  service.desktopPinSnapshot = () => ({ ...state(), elapsedMs: ++samples * 100 });
  const child = await open();
  for (let i = 0; i < 10 && child.frames.length < 2; i++) await wait(10);
  assert.ok(child.frames.length >= 2);
  assert.deepEqual(child.frames.slice(0, 2).map(x => [x.seq, x.elapsedMs]), [[1, 100], [2, 200]]);
  child.send({ type: 'closed' });
  assert.equal(listeners.size, 0);
});

test('return does not stop recording; EOF and crash retire tokens, clear listeners, and allow a clean restart', async t => {
  const { overlay, open, actions, listeners } = harness(t);
  const first = await open();
  const action = makeAction(first);
  assert.equal((await overlay.requestReturn()).phase, 'ready');
  assert.deepEqual(first.frames.at(-1), { v: 1, type: 'return' });
  first.stdout.end();
  await tick();
  assert.notEqual(overlay.status().phase, 'ready');
  assert.equal(listeners.size, 0);
  const reopened = overlay.open();
  await wait(20);
  // open() must wait for the EOF helper to be gone, not create a second window eagerly.
  assert.equal(first.exits, 1);
  // Supply readiness through the test harness's normal helper without starting another child.
  const second = await open();
  assert.equal((await reopened).phase, 'ready');
  assert.notEqual(second.frames[0].sessionId, first.frames[0].sessionId);
  second.send(action);
  second.send(makeAction(second));
  await tick();
  assert.equal(actions.length, 1);
  second.emit('exit', 9);
  assert.equal(overlay.status().phase, 'failed');
  assert.equal(listeners.size, 0);
});

test('abort during async launch settles open and closes a late helper without accepting any action', async t => {
  const launch = deferred(), child = fakeChild();
  let launchSignal;
  const { overlay, controller, actions, listeners } = harness(t, { startChild: ({ dataDir, signal }) => {
    assert.equal(dataDir, 'synthetic');
    launchSignal = signal;
    return launch.promise;
  } });
  const opened = overlay.open();
  await tick();
  controller.abort();
  assert.equal(launchSignal.aborted, true);
  assert.equal((await opened).phase, 'closed');
  launch.resolve(child);
  await tick();
  assert.equal(child.stdin.writableEnded, true);
  assert.ok(child.frames.every(x => x.type === 'quit'));
  for (let i = 0; i < 10 && child.exits === 0; i++) await wait(5);
  assert.equal(child.exits, 1);
  assert.equal(actions.length, 0);
  assert.equal(listeners.size, 0);
});

test('unsupported platform never launches and a missing ready is bounded', async t => {
  const unsupported = harness(t, { platform: 'linux', startChild: () => assert.fail('unsupported launch') });
  assert.equal((await unsupported.overlay.open()).phase, 'unavailable');
  const child = fakeChild();
  const timeout = harness(t, { startChild: () => child, readyTimeoutMs: 10 });
  assert.equal((await timeout.overlay.open()).phase, 'failed');
  assert.ok(child.frames.some(x => x.type === 'quit'));
});

test('invalid action with valid session and opId returns negative ack and stalled startChild times out', async t => {
  const child = fakeChild();
  const { overlay } = harness(t, { startChild: () => child });
  const opening = overlay.open();
  await tick();
  child.send({ v: 1, type: 'ready' });
  await opening;
  const state = child.frames.find(x => x.type === 'state');
  const opId = uuid(999);
  child.send({ v: 1, type: 'action', sessionId: state.sessionId, meetingId: null, action: 'note', opId, text: 'bad\x7ftext' });
  await tick();
  const ack = child.frames.find(x => x.type === 'ack' && x.opId === opId);
  assert.ok(ack, 'negative ack returned for invalid note payload');
  assert.equal(ack.ok, false);

  const stalled = harness(t, { startChild: () => new Promise(() => {}), launchTimeoutMs: 15 });
  assert.equal((await stalled.overlay.open()).phase, 'failed');
});
