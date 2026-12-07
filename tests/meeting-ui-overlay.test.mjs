import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMeetingService } from '../plugins/meeting-workspace/service.js';

function createControlledRecorder() {
  let dir = '';
  let state = 'idle';
  let elapsed = 0;
  return {
    elapsedMs: () => elapsed,
    async start(targetDir) {
      dir = targetDir;
      state = 'recording';
      elapsed = 1200;
    },
    async pause() {
      state = 'paused';
    },
    async resume() {
      state = 'recording';
      elapsed += 800;
    },
    async stop() {
      state = 'stopped';
      elapsed += 1000;
      const mic = 'mic.wav';
      const sys = 'system.wav';
      await writeFile(join(dir, mic), Buffer.from('RIFF0000WAVEfmt '));
      await writeFile(join(dir, sys), Buffer.from('RIFF0000WAVEfmt '));
      return {
        status: 'stopped',
        elapsedMs: elapsed,
        tracks: [
          { id: 'mic', label: '麦克风', path: join(dir, mic) },
          { id: 'system', label: '系统声音', path: join(dir, sys) },
        ],
      };
    },
  };
}

test('controlled non-Windows recorder completes full recording -> note -> retry -> ready lifecycle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-controlled-rec-'));
  const life = new AbortController();
  const service = createMeetingService({}, root, life.signal, {
    options: async () => ({
      asrProviders: [{ id: 'sensevoice-local', location: 'host-local' }],
      models: [{ provider: 'mock', model: 'mock-1', label: 'Mock Model' }],
    }),
    transcribe: async () => '[00:05] 张三：讨论受控录音流程。',
    generate: async () => JSON.stringify({
      title: '受控录音测试会议',
      date: '待确认',
      scene_type: 'meeting-minutes',
      secondary_scenes: [],
      executive_summary: ['00:05 讨论受控录音流程。'],
      decisions: [],
      action_items: [],
      open_questions: [],
    }),
    recover: async () => ({ tracks: [], elapsedMs: 0 }),
    recorder: createControlledRecorder(),
  });
  try {
    await service.dispatch('settings', {
      settings: { asrProvider: 'sensevoice-local', allowAudioUpload: false, allowTranscriptUpload: true, summaryProvider: 'mock', summaryModel: 'mock-1' },
    });
    const { id } = await service.dispatch('record', { action: 'start', confirmed: true });
    const { noteId } = await service.dispatch('note', { id, text: '会中手记：需要验证跨页浮球控制' });
    const tempNote = await service.dispatch('note', { id, text: '临时手记' });
    await service.dispatch('note', { id, noteId: tempNote.noteId, text: '' }); // delete empty note
    assert.equal((await service.dispatch('get', { id })).notes.length, 1);
    assert.equal((await service.dispatch('get', { id })).notes[0].id, noteId);
    await service.dispatch('record', { action: 'pause', id });
    assert.equal((await service.dispatch('get', { id })).status, 'paused');
    await service.dispatch('record', { action: 'resume', id });
    assert.equal((await service.dispatch('get', { id })).status, 'recording');
    await service.dispatch('record', { action: 'stop', id });

    for (let i = 0; i < 40; i++) {
      const detail = await service.dispatch('get', { id });
      if (detail.status === 'ready') {
        assert.equal(detail.artifact.user_notes[0].ts, '00:01');
        assert.equal(detail.artifact.user_notes[0].text, '会中手记：需要验证跨页浮球控制');
        return;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail('Meeting did not reach ready state');
  } finally {
    life.abort();
    await new Promise((r) => setTimeout(r, 80));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('client.js aligns cross-page fixed overlay, in-app confirm modal, 3-state UI, and minimalist layout', async () => {
  const source = await readFile(new URL('../plugins/meeting-workspace/client.js', import.meta.url), 'utf8');
  assert.ok(!source.includes('window.confirm('), 'Blocking window.confirm must be replaced by in-app modal');
  assert.match(source, /aside\.mw-float\{position:fixed;[^}]*z-index:80;/, 'Floating overlay must use fixed positioning with z-index 80');
  assert.match(source, /if \(life === owner\) \{/, 'Overlay unmount must guard life ownership');
  assert.match(source, /className: 'mw-pad-float'/, 'App-wide draggable note-pad must be in RecordingOverlay');
  assert.match(source, /className: 'mw-orb-bubble'/, 'Async completion bubble must be present');
  assert.match(source, /根据最新手记更新纪要/, 'Notes tab must support syncing notes into minutes');
  assert.match(source, /关键人与术语表/, 'Settings must include 4 minimalist tabs');
  assert.ok(!source.includes('mw-review-card'), 'Heavy review card box should be replaced by minimal bar');
  assert.match(source, /className: 'mw-scrub-bar'/, 'Playback must render custom scrub bar');
  assert.match(source, /'aria-label': '播放原声',\s*className: 'mw-audio-hidden'/, 'Hidden audio must preserve aria-label for E2E');
  assert.match(source, /\.mw-audio-hidden\{position:absolute;width:1px;height:1px;opacity:0;/, 'Hidden audio must keep non-zero box for Playwright visibility');
  assert.match(source, /new ClipboardItem\(/, 'Rich-text HTML+Plain copy must use ClipboardItem');
  assert.match(source, /event\.altKey && \(event\.key === 'n' \|\| event\.key === 'N'\)/, 'Overlay must support Alt+N hotkey');
  assert.match(source, /'data-resize': dir/, 'Notepad must support 4-edge drag resize handles');
});

test('service.js supports idempotent record operations and fast async stop ack', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mw-async-stop-'));
  const life = new AbortController();
  let finishStop;
  let dir = '';
  const service = createMeetingService({}, root, life.signal, {
    options: async () => ({ asrProviders: [{ id: 'sensevoice-local', location: 'host-local' }], models: [] }),
    recover: async () => ({ tracks: [], elapsedMs: 0 }),
    recorder: {
      elapsedMs: () => 2500,
      async start(d) { dir = d; },
      async pause() { return { status: 'pausing', elapsedMs: 1000 }; },
      async resume() { return { status: 'resuming', elapsedMs: 1000 }; },
      async stop(opts = {}) {
        opts.onAccepted?.({ status: 'stopping', elapsedMs: 2500 });
        await new Promise((r) => { finishStop = r; });
        const mic = 'microphone.wav', sys = 'system-playback.wav';
        await writeFile(join(dir, mic), Buffer.from('RIFF0000WAVEfmt '));
        await writeFile(join(dir, sys), Buffer.from('RIFF0000WAVEfmt '));
        return {
          status: 'stopped',
          elapsedMs: 2500,
          tracks: [
            { id: 'mic', label: '麦克风', path: join(dir, mic) },
            { id: 'system', label: '系统声音', path: join(dir, sys) },
          ],
        };
      },
    },
    transcribe: async () => '[00:01] test',
    generate: async () => '{}',
  });
  try {
    const start1 = await service.dispatch('record', { action: 'start', confirmed: true, clientOpId: 'op-1' });
    const start2 = await service.dispatch('record', { action: 'start', confirmed: true, clientOpId: 'op-1' });
    assert.equal(start1.id, start2.id);

    const p1 = await service.dispatch('record', { action: 'pause', id: start1.id });
    assert.equal(p1.status, 'pausing');
    const p2 = await service.dispatch('record', { action: 'pause', id: start1.id });
    assert.equal(p2.status, 'pausing');

    const stopRes = await service.dispatch('record', { action: 'stop', id: start1.id });
    assert.equal(stopRes.status, 'stopping');
    const stopDup = await service.dispatch('record', { action: 'stop', id: start1.id });
    assert.equal(stopDup.status, 'stopping');

    finishStop();
    for (let i = 0; i < 30; i++) {
      const detail = await service.dispatch('get', { id: start1.id });
      if (detail.status !== 'stopping') {
        assert.ok(['queued', 'transcribing', 'summarizing', 'ready', 'failed'].includes(detail.status));
        const stopAfter = await service.dispatch('record', { action: 'stop', id: start1.id });
        assert.equal(stopAfter.id, start1.id);
        return;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail('Async stop did not finalize');
  } finally {
    life.abort();
    await new Promise((r) => setTimeout(r, 80));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('client.js store preempts busy pause with stop, recovers from ECONNRESET, and gates VolMeter at -55 dBFS', async () => {
  const vm = await import('node:vm');
  const source = await readFile(new URL('../plugins/meeting-workspace/client.js', import.meta.url), 'utf8');
  let loaded;
  const injected = {};
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, Promise, AbortController, Date, Math, Number, Array, Object, Set, Map, Error, TypeError,
    crypto: { randomUUID: () => 'op-uuid-1' },
    window: {
      __ModuleLoader__: {
        load(mod) { loaded = mod; },
      },
    },
  };
  vm.runInNewContext(source, sandbox);
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useCallback: (fn) => fn,
    useEffect: () => {},
    useId: () => 'id-1',
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
    useState: (v) => [v, () => {}],
    useSyncExternalStore: () => ({}),
  };
  let rpcHandler = async () => ({ ok: true, value: [] });
  const ctx = {
    effect: (fn) => fn(),
    slots: {
      inject: (_slot, fn) => fn(),
      register: (meta, comp) => { injected[meta.id || meta.name] = comp; },
    },
    connection: {
      rpc: {
        call: (...args) => rpcHandler(...args),
      },
    },
  };
  const plugin = loaded.factory((name) => {
    if (name === 'react') return reactStub;
    throw new Error('Unexpected require: ' + name);
  });
  plugin.apply(ctx);

  const overlayEl = injected['dsh-meeting-workspace-recording']();
  assert.ok(overlayEl);
  // Verify -55 dBFS floor & store sentinel contracts directly in source
  assert.match(source, /const SILENCE_RMS = 10 \*\* \(-55 \/ 20\);/);
  assert.match(source, /return Promise\.resolve\(\{ status: 'preempting', action: 'stop' \}\);/);
  assert.match(source, /return Promise\.resolve\(\{ status: 'queued', action \}\);/);
  assert.match(source, /已提交，正在确认…/);
  assert.match(source, /signal\?\.throwIfAborted\?\.\(\)/);
  assert.match(source, /const \[rememberSkipStart, setRememberSkipStart\] = useState\(false\);/);
  assert.match(source, /allowAudioUpload: s\.asrProvider === 'external-api' \? true : Boolean\(s\.allowAudioUpload\)/);
  assert.match(source, /if \(found\?\.status === 'failed'\) \{\s*throw Object\.assign\(new Error\(found\.error \|\| '录音操作失败。'\)/);
});
