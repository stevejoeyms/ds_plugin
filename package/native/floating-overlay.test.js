import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createFloatingOverlay } from '../floating-overlay.js';

test('floating overlay forwards recordingHealth and clockFrozen to native child state frames', async () => {
  const sent = [];
  const listeners = new Set();
  let snapshot = {
    meetingId: 'm-1',
    status: 'recording',
    elapsedMs: 12000,
    clockFrozen: true,
    recordingHealth: 'stale',
    notes: [],
    telemetry: null,
    warning: '录音已失去健康确认',
  };
  const service = {
    desktopPinSnapshot: async () => snapshot,
    subscribeDesktopPin: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    dispatchDesktopPin: async () => ({ ok: true }),
  };
  const overlay = createFloatingOverlay({
    service,
    signal: new AbortController().signal,
    profileName: 'desktop',
    platform: 'win32',
    dataDir: '/tmp',
    startChild: () => {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdin.on('data', (chunk) => {
        for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
          sent.push(JSON.parse(line));
        }
      });
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      setImmediate(() => child.stdout.write('{"v":1,"type":"ready"}\n'));
      return child;
    },
  });
  const res = await overlay.open();
  assert.equal(res.ready, true);
  const stateMsg = sent.find((m) => m.type === 'state');
  assert.ok(stateMsg);
  assert.equal(stateMsg.recordingHealth, 'stale');
  assert.equal(stateMsg.clockFrozen, true);
  await overlay.close();
});
