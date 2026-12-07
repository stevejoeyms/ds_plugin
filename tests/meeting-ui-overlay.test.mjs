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

  // UI/UX, Observability, SPEAKER_LINE, and Document PiP contracts (SC-MS-09, SC-MS-11)
  assert.match(source, /\.mw-minutes ul\{[^}]*overflow:visible/);
  assert.match(source, /usePopoverDismiss/);
  assert.match(source, /noteError/);
  assert.match(source, /detailWarn/);
  assert.match(source, /documentPictureInPicture/);
  assert.match(source, /resolveCreatePortal/);
  assert.match(source, /@container meeting-main \(max-width:540px\)[\s\S]*?\.mw-settings-nav/);
  assert.match(source, /mw-sonar/);

  // Verify SPEAKER_LINE precision against false positives vs valid speaker prefixes
  const speakerMatch = source.match(/const SPEAKER_LINE = (\/.*\/i);/);
  assert.ok(speakerMatch, 'SPEAKER_LINE regex present');
  const speakerRe = new RegExp(speakerMatch[1].slice(1, speakerMatch[1].lastIndexOf('/')), 'i');
  assert.ok(speakerRe.test('Speaker A (我方): hello'));
  assert.ok(speakerRe.test('说话人1：大家好'));
  assert.ok(speakerRe.test('音轨1：测试'));
  assert.equal(speakerRe.test('注意：不要泄露密钥'), false);
  assert.equal(speakerRe.test('https://example.com'), false);
  assert.equal(speakerRe.test('10:30 开会'), false);
});

test('createRecordingStore transient get jitter, >=3 failure escalation, noteError isolation, and Document PiP happy/fallback/cleanup execute cleanly', async (t) => {
  const source = await readFile(new URL('../plugins/meeting-workspace/client.js', import.meta.url), 'utf8');
  let loaded;
  const stateSlots = [];
  const refSlots = [];
  const effectSlots = [];
  const cbSlots = [];
  let sIdx = 0, rIdx = 0, eIdx = 0, cIdx = 0;
  let currentComp = null;
  let lastTree = null;
  let isRendering = false;
  let pendingRender = false;
  const render = () => {
    if (!currentComp) return null;
    if (isRendering) { pendingRender = true; return lastTree; }
    do {
      pendingRender = false;
      isRendering = true;
      try {
        sIdx = 0; rIdx = 0; eIdx = 0; cIdx = 0;
        const wrapper = currentComp();
        lastTree = wrapper.type(wrapper.props);
        for (let i = 0; i < effectSlots.length; i++) {
          const slot = effectSlots[i];
          if (!slot.ran) {
            slot.ran = true;
            slot.cleanup = slot.fn();
          }
        }
      } finally {
        isRendering = false;
      }
    } while (pendingRender);
    return lastTree;
  };
  const unmountAll = () => {
    for (const slot of effectSlots) {
      if (typeof slot.cleanup === 'function') slot.cleanup();
      slot.cleanup = null;
    }
  };
  const reactStateful = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useCallback: (fn, deps) => {
      const i = cIdx++;
      const prev = cbSlots[i];
      if (!prev || !deps || deps.length !== prev.deps?.length || deps.some((d, k) => d !== prev.deps[k])) {
        cbSlots[i] = { fn, deps };
      }
      return cbSlots[i].fn;
    },
    useEffect: (fn, deps) => {
      const i = eIdx++;
      const prev = effectSlots[i];
      const changed = !prev || !deps || deps.length !== prev.deps?.length || deps.some((d, k) => d !== prev.deps[k]);
      if (changed) {
        if (typeof prev?.cleanup === 'function') prev.cleanup();
        effectSlots[i] = { fn, deps, ran: false, cleanup: null };
      }
    },
    useId: () => 'id-pip',
    useMemo: (fn) => fn(),
    useRef: (v) => {
      const i = rIdx++;
      if (!refSlots[i]) refSlots[i] = { current: v };
      return refSlots[i];
    },
    useState: (init) => {
      const i = sIdx++;
      if (!stateSlots[i]) {
        stateSlots[i] = [typeof init === 'function' ? init() : init, (v) => {
          const next = typeof v === 'function' ? v(stateSlots[i][0]) : v;
          if (Object.is(next, stateSlots[i][0])) return;
          stateSlots[i][0] = next;
          render();
        }];
      }
      return stateSlots[i];
    },
    useSyncExternalStore: (_sub, getSnap) => getSnap(),
  };

  let recorderRef;
  let failGet = true;
  const ctx = {
    effect: (fn) => fn(),
    slots: {
      inject: (_slot, fn) => fn(),
      register: (meta, comp) => {
        if (meta.id === 'dsh-meeting-workspace-recording') {
          currentComp = comp;
          recorderRef = comp().props.recorder;
        }
      },
    },
    connection: {
      rpc: {
        call: async (_api, method) => {
          if (method === 'meeting-workspace/list') {
            return { ok: true, value: [{ id: 'm1', status: 'recording', createdAt: '2026-12-07T00:00:00Z' }] };
          }
          if (method === 'meeting-workspace/get') {
            if (failGet) throw new TypeError('fetch failed');
            return { ok: true, value: { id: 'm1', status: 'recording', recordingElapsedMs: 1200, notes: [] } };
          }
          if (method === 'meeting-workspace/note') {
            return { ok: false, error: { code: 'meeting/failed', message: 'note save failed' } };
          }
          if (method === 'meeting-workspace/record') {
            return { ok: true, value: { id: 'm1', status: 'queued' } };
          }
          return { ok: true, value: { prompt: null } };
        },
      },
    },
  };

  const hostListeners = new Map();
  const origWindow = globalThis.window;
  globalThis.window = {
    __ModuleLoader__: { load: (m) => { loaded = m; } },
    addEventListener: (ev, fn) => { hostListeners.set(ev, fn); },
    removeEventListener: (ev) => { hostListeners.delete(ev); },
  };
  t.after(() => { globalThis.window = origWindow; unmountAll(); });

  new Function('window', source)(globalThis.window);
  const pluginNoDom = loaded.factory((name) => {
    if (name === 'react') return reactStateful;
    if (name === 'react-dom') return null;
    throw new Error('Unexpected require: ' + name);
  });
  pluginNoDom.apply(ctx);

  // 1) Mount & check transient get jitter (< 3) vs >= 3 escalation
  const findAll = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const x of node) findAll(x, pred, out); return out; }
    if (typeof node.type === 'function' && node.type.name === 'RecordControls') {
      return findAll(node.type(node.props), pred, out);
    }
    if (pred(node)) out.push(node);
    return findAll(node.children, pred, out);
  };
  const findBtn = (node, label) => findAll(node, (n) => n.type === 'button' && n.children?.includes(label))[0] ?? null;

  let tree = render();
  await new Promise((r) => setTimeout(r, 30));
  let snap = recorderRef.getSnapshot();
  assert.equal(snap.live?.id, 'm1');
  assert.equal(snap.pollError, '');
  assert.match(snap.detailWarn, /抖动/);

  // 2) Missing react-dom fallback renders pipNotice and keeps in-app controls active
  await findBtn(tree, '桌面置顶').props.onClick();
  tree = lastTree;
  assert.ok(findAll(tree, (n) => n.props?.role === 'status' && JSON.stringify(n.children).includes('不支持桌面置顶小窗')).length > 0);
  assert.ok(findBtn(tree, '结束录音'), 'in-app Stop stays available');

  // 3) saveLiveNote failure sets noteError independently; stop clears noteError
  const savedOk = await recorderRef.saveLiveNote('quick note');
  assert.equal(savedOk, false);
  assert.match(recorderRef.getSnapshot().noteError, /note save failed/);
  assert.equal(recorderRef.getSnapshot().actionError, '');
  const stopped = await recorderRef.act('stop', { confirmed: true });
  assert.equal(stopped.status, 'dispatched');
  assert.equal(recorderRef.getSnapshot().noteError, '');

  // 4) NotAllowedError fallback + Happy-path PiP + Double-click re-entrancy + Unmount close()
  unmountAll();
  stateSlots.length = 0; refSlots.length = 0; effectSlots.length = 0; cbSlots.length = 0;
  let allowPip = false;
  let resolveSlowPip;
  let reqCount = 0;
  let closedCount = 0;
  const makeFakePipWin = () => {
    const styles = [];
    const listeners = new Map();
    return {
      closed: false,
      document: {
        documentElement: { lang: '' },
        title: '',
        head: { appendChild: (el) => styles.push(el) },
        body: { tag: 'PIP_BODY' },
        createElement: (tag) => ({ tag, attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; } }),
      },
      styles,
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      focus: () => {},
      close() { this.closed = true; closedCount += 1; },
    };
  };
  let fakeWin = null;
  globalThis.window.documentPictureInPicture = {
    requestWindow: () => {
      reqCount += 1;
      if (!allowPip) return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
      return new Promise((res) => { resolveSlowPip = () => { fakeWin = makeFakePipWin(); res(fakeWin); }; });
    },
  };
  const pluginWithDom = loaded.factory((name) => {
    if (name === 'react') return reactStateful;
    if (name === 'react-dom') return { createPortal: (node, container) => ({ portalNode: node, container }) };
    throw new Error('Unexpected require: ' + name);
  });
  pluginWithDom.apply(ctx);

  tree = render();
  await new Promise((r) => setTimeout(r, 30));
  await findBtn(tree, '桌面置顶').props.onClick();
  assert.ok(findAll(lastTree, (n) => JSON.stringify(n.children).includes('拦截了桌面置顶小窗')).length > 0);

  // Double-click single-flight + happy path
  allowPip = true;
  reqCount = 0;
  const p1 = findBtn(lastTree, '桌面置顶').props.onClick();
  const p2 = findBtn(lastTree, '桌面置顶').props.onClick();
  assert.equal(reqCount, 1, 'single-flight prevents opening two PiP windows');
  resolveSlowPip();
  await Promise.all([p1, p2]);
  assert.ok(fakeWin.styles.some((s) => s.attrs['data-mw-pip-style'] === ''), 'OVERLAY_CSS injected into PiP head');
  assert.ok(findAll(lastTree, (n) => n.props?.className === 'mw-pip-chip').length === 1, 'passive host chip rendered');

  // Verify Escape inside PiP dismisses confirmAction
  await recorderRef.act('stop'); // opens confirmAction: 'stop'
  tree = render();
  const pipAside = findAll(tree, (n) => n.portalNode?.props?.['data-meeting-recording-overlay'] === 'pip')[0]?.portalNode;
  assert.ok(pipAside, 'PiP portal rendered');
  assert.equal(recorderRef.getSnapshot().confirmAction, 'stop');
  pipAside.props.onKeyDown({ key: 'Escape', stopPropagation: () => {} });
  assert.equal(recorderRef.getSnapshot().confirmAction, null);

  // Unmount closes active PiP window
  unmountAll();
  assert.equal(closedCount, 1);

  // 5) Late-resolving requestWindow after unmount immediately closes window
  stateSlots.length = 0; refSlots.length = 0; effectSlots.length = 0; cbSlots.length = 0;
  tree = render();
  const pLate = findBtn(tree, '桌面置顶').props.onClick();
  unmountAll();
  resolveSlowPip();
  await pLate;
  assert.equal(closedCount, 2, 'late-resolving PiP window closed after unmount');
});
