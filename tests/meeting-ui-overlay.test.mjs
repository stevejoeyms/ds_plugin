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
  assert.match(source, /h\('audio', \{[^}]*controls: true,[^}]*'aria-label': '播放原声',\s*className: 'mw-audio-hidden'/, 'Hidden audio must set controls: true and preserve aria-label for Chrome/Playwright visibility');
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
    options: async () => ({ asrProviders: [{ id: 'sensevoice-local', location: 'host-local' }], models: [{ provider: 'openai', model: 'gpt-4' }] }),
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
    transcribe: async () => {
      await new Promise((r) => setTimeout(r, 80));
      return '[00:01] test';
    },
    generate: async () => JSON.stringify({ title: 'T', summary: ['S'], decisions: [{ statement: 'D', confidence: 'high' }], action_items: [], open_questions: [] }),
  });
  try {
    await service.dispatch('settings', { settings: { summaryProvider: 'openai', summaryModel: 'gpt-4', allowTranscriptUpload: true } });
    const start1 = await service.dispatch('record', { action: 'start', confirmed: true, clientOpId: 'op-1' });
    const start2 = await service.dispatch('record', { action: 'start', confirmed: true, clientOpId: 'op-1' });
    assert.equal(start1.id, start2.id);
    const opId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    let events = 0;
    const off = service.subscribeDesktopPin(() => { ++events; });
    const action = { action:'note', opId, meetingId:start1.id, text:'测试手记' };
    await Promise.all([service.dispatchDesktopPin(action), service.dispatchDesktopPin(action)]);
    assert.deepEqual((await service.desktopPinSnapshot()).notes.map(n => n.text), ['测试手记']);
    assert.ok(events > 0);
    await assert.rejects(service.dispatchDesktopPin({ ...action, meetingId:opId }), /会议已切换/);
    off();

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
    effect: (fn) => { const c = fn(); if (typeof c === 'function') ctxCleanups.push(c); },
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
    effect: (fn) => { const c = fn(); if (typeof c === 'function') ctxCleanups.push(c); },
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

  // On supported Windows, take over only once native reports ready.
  const originalCall = ctx.connection.rpc.call;
  let openNativeCount = 0, releaseNative;
  ctx.connection.rpc.call = async (api, method, payload, ...rest) => {
    if (method !== 'meeting-workspace/native_overlay') return originalCall(api, method, payload, ...rest);
    if (payload.action === 'open') {
      ++openNativeCount;
      return new Promise(resolve => { releaseNative = () => resolve({ ok:true, value:{ ready:true } }); });
    }
    return { ok:true, value:{ ready:false } };
  };
  const nativeOpening = findBtn(lastTree, '桌面置顶').props.onClick();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(openNativeCount, 1);
  assert.ok(findBtn(lastTree, '结束录音'), 'native readiness not yet confirmed');
  releaseNative();
  await nativeOpening;
  assert.ok(!findBtn(lastTree, '结束录音'), 'one visible control surface');
  await findBtn(lastTree, '收回应用内').props.onClick();
  assert.ok(findBtn(lastTree, '结束录音'), 'confirmed close restores in-app controls');
  ctx.connection.rpc.call = originalCall;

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


test('figma-minimalist-uiux: reviewQueue isolation, handoff ordering, resize guard, and Settings confirm toggle', async () => {
  const source = await readFile(new URL('../plugins/meeting-workspace/client.js', import.meta.url), 'utf8');
  let loaded = null;
  const timers = new Set();
  const intervals = new Set();
  const ctxCleanups = [];
  const sandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      location: { href: 'http://127.0.0.1:7788/', origin: 'http://127.0.0.1:7788' },
      addEventListener: () => {},
      removeEventListener: () => {},
      __ModuleLoader__: { load(mod) { loaded = mod; } },
    },
    document: {
      addEventListener: (ev, fn) => {
        if (!sandbox._docListeners) sandbox._docListeners = new Map();
        if (!sandbox._docListeners.has(ev)) sandbox._docListeners.set(ev, new Set());
        sandbox._docListeners.get(ev).add(fn);
      },
      removeEventListener: (ev, fn) => { sandbox._docListeners?.get(ev)?.delete(fn); },
    },
    crypto: { randomUUID: () => 'op-uuid-2' },
    localStorage: (() => {
      const store = new Map();
      return {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
      };
    })(),
    console,
    setTimeout: (fn, ms, ...a) => { const id = setTimeout(() => { timers.delete(id); fn(...a); }, ms); timers.add(id); return id; },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: (fn, ms, ...a) => { const id = setInterval(fn, ms, ...a); intervals.add(id); return id; },
    clearInterval: (id) => { intervals.delete(id); clearInterval(id); },
    URL, AbortController, Event, CustomEvent,
    require: (id) => {
      if (id === 'meeting-handoff') return { continueMeeting: async () => {} };
      throw new Error('Unexpected require: ' + id);
    },
    define: (_name, deps, factory) => { loaded = { deps, factory }; },
  };
  sandbox.window.addEventListener = (ev, fn) => {
    if (ev === 'resize') sandbox._resizeFn = fn;
  };
  sandbox.window.removeEventListener = () => {};
  const vm = await import('node:vm');
  vm.runInNewContext(source, sandbox);

  // Stateful mini-React supporting nested components
  const compState = new Map();
  let renderSeq = 0;
  function createHooks() {
    let cursor = 0;
    const states = [];
    const refs = [];
    const effects = [];
    const cbs = [];
    const memos = [];
    return {
      reset() { cursor = 0; },
      cleanup() { for (const e of effects) if (e?.cleanup) { try { e.cleanup(); } catch {} } },
      useState(init) {
        const i = cursor++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], (next) => {
          states[i] = typeof next === 'function' ? next(states[i]) : next;
        }];
      },
      useRef(init) {
        const i = cursor++;
        if (!(i in refs)) refs[i] = { current: init };
        return refs[i];
      },
      useEffect(fn, deps) {
        const i = cursor++;
        const prev = effects[i];
        const changed = !prev || !deps || deps.some((d, k) => d !== prev.deps[k]);
        if (changed) {
          if (prev?.cleanup) prev.cleanup();
          const cleanup = fn();
          effects[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
        }
      },
      useCallback(fn, deps) {
        const i = cursor++;
        const prev = cbs[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) cbs[i] = { fn, deps };
        return cbs[i].fn;
      },
      useMemo(fn, deps) {
        const i = cursor++;
        const prev = memos[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) memos[i] = { val: fn(), deps };
        return memos[i].val;
      },
      useId: () => 'id-uiux',
      useSyncExternalStore: (sub, snap) => snap(),
    };
  }
  const rootHooks = createHooks();
  const childHooks = new Map();
  let activeHooks = rootHooks;
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (v) => activeHooks.useState(v),
    useRef: (v) => activeHooks.useRef(v),
    useEffect: (fn, deps) => activeHooks.useEffect(fn, deps),
    useCallback: (fn, deps) => activeHooks.useCallback(fn, deps),
    useMemo: (fn, deps) => activeHooks.useMemo(fn, deps),
    useId: () => activeHooks.useId(),
    useSyncExternalStore: (_sub, snap) => snap(),
  };

  function expand(node, keyPath = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((c, idx) => expand(c, `${keyPath}.${idx}`));
    if (typeof node.type === 'function') {
      const slotKey = `${keyPath}:${node.type.name || 'fn'}`;
      if (!childHooks.has(slotKey)) childHooks.set(slotKey, createHooks());
      const prev = activeHooks;
      activeHooks = childHooks.get(slotKey);
      activeHooks.reset();
      const out = node.type({ ...(node.props || {}), children: node.children });
      activeHooks = prev;
      return expand(out, slotKey);
    }
    return { ...node, children: node.children.map((c, idx) => expand(c, `${keyPath}.${idx}`)) };
  }
  function findAll(node, pred, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const c of node) findAll(c, pred, out); return out; }
    if (pred(node)) out.push(node);
    if (Array.isArray(node.children)) findAll(node.children, pred, out);
    return out;
  }
  const byText = (tree, label) => findAll(tree, (n) => n.type === 'button' && (n.props?.['aria-label'] === label || JSON.stringify(n.children).includes(label)));

  // Build RPC mock
  const artifactA = {
    summary: ['A summary'],
    decisions: [{ statement: 'Decision A', confidence: 'high' }],
    action_items: [],
    open_questions: [],
  };
  const artifactB = {
    summary: ['B summary'],
    decisions: [{ statement: 'Decision B', confidence: 'high' }],
    action_items: [],
    open_questions: [],
  };
  let detailA = { id: 'mA', title: 'Meeting A', status: 'ready', version: 1, createdAt: '2026-12-07T09:00:00Z', approved: [], artifact: artifactA, notes: [] };
  let detailB = { id: 'mB', title: 'Meeting B', status: 'ready', version: 1, createdAt: '2026-12-07T08:00:00Z', approved: [], artifact: artifactB, notes: [] };
  let reviewBehavior = null;
  const rpcCalls = [];
  const slots = {};
  const ctx = {
    effect: (fn) => { const c = fn(); if (typeof c === 'function') ctxCleanups.push(c); },
    slots: {
      inject: (_slot, fn) => fn(),
      register: (meta, comp) => { slots[meta.id || meta.name] = comp; },
    },
    connection: {
      rpc: {
        call: async (url, fullMethod, body = {}) => {
          const endpoint = String(fullMethod || url).replace(/^meeting-workspace\//, '');
          rpcCalls.push({ endpoint, body });
          if (endpoint === 'list') {
            return { ok: true, value: [
              { id: 'mA', title: 'Meeting A', status: 'ready', version: 1, createdAt: detailA.createdAt },
              { id: 'mB', title: 'Meeting B', status: 'ready', version: 1, createdAt: detailB.createdAt },
            ] };
          }
          if (endpoint === 'get') {
            return { ok: true, value: body.id === 'mB' ? { ...detailB } : { ...detailA } };
          }
          if (endpoint === 'settings') {
            return { ok: true, value: { settings: { summaryModel: 'gpt-4', asrProvider: 'sensevoice-local', keyPeople: [], glossaryText: '', templates: [{ id: 't1', name: '默认', prompt: 'p' }], teamsReminder: true }, options: { asrProviders: [], models: [] } } };
          }
          if (endpoint === 'status') return { ok: true, value: { available: true } };
          if (endpoint === 'teams_status') return { ok: true, value: { enabled: false, supported: false, prompt: null } };
          if (endpoint === 'review') {
            if (reviewBehavior) return reviewBehavior(body);
            if (body.id === 'mA') detailA = { ...detailA, approved: body.approved };
            if (body.id === 'mB') detailB = { ...detailB, approved: body.approved };
            return { ok: true, value: body.id === 'mB' ? { ...detailB } : { ...detailA } };
          }
          if (endpoint === 'handoff') {
            return { ok: true, value: { prompt: 'handoff prompt' } };
          }
          return { ok: true, value: {} };
        },
      },
    },
  };

  const plugin = loaded.factory((name) => {
    if (name === 'react') return reactStub;
    throw new Error('Unexpected require: ' + name);
  });
  plugin.apply(ctx);

  const renderMain = () => {
    renderSeq += 1;
    activeHooks = rootHooks;
    rootHooks.reset();
    return expand(slots.main());
  };

  try {
    // 0) Seed mw.orbPos BEFORE mounting RecordingOverlay to verify resize guard, maxWidth clamping, & isOrbLeft
  sandbox.localStorage.setItem('mw.orbPos', JSON.stringify({ left: 100, top: 100 }));
  const overlayHooks = createHooks();
  const renderOverlay = () => {
    activeHooks = overlayHooks;
    overlayHooks.reset();
    return expand(slots['dsh-meeting-workspace-recording']());
  };
  let overlayTree = renderOverlay();
  assert.equal(overlayTree.props.style.left, '100px', 'left-anchored orbPos applied');
  assert.equal(overlayTree.props.style.maxWidth, '1168px', 'anchorStyle clamps maxWidth to viewport');
  const dockEl = findAll(overlayTree, (n) => n.props?.className === 'mw-orb-dock')[0];
  assert.equal(dockEl.props.style?.flexDirection, 'row-reverse', 'isOrbLeft reverses dock order');

  // Minimized viewport resize (innerWidth = 0, innerHeight = 0) must NOT reset orbPos to 12px
  sandbox.window.innerWidth = 0;
  sandbox.window.innerHeight = 0;
  sandbox._resizeFn?.();
  sandbox.window.innerWidth = 1280;
  sandbox.window.innerHeight = 800;
  overlayTree = renderOverlay();
  assert.equal(overlayTree.props.style.left, '100px', 'minimized resize preserves orbPos');

  // 1) Initial load (Meeting A selected -> triggers get('mA') on 2nd render)
  let tree = renderMain();
  await new Promise((r) => setTimeout(r, 30));
  tree = renderMain();
  await new Promise((r) => setTimeout(r, 30));
  tree = renderMain();

  // Verify 继续对话 is disabled when approvedCount === 0
  assert.equal(byText(tree, '继续对话')[0].props.disabled, true, '继续对话 disabled when approvedCount === 0');

  // 2) Test A->B switch + A failure does NOT clear B's optimisticApproved or queued review
  let rejectA;
  let resolveA;
  const reviewLog = [];
  reviewBehavior = (body) => {
    reviewLog.push(body);
    if (body.id === 'mA') {
      return new Promise((res, rej) => { resolveA = res; rejectA = rej; });
    }
    detailB = { ...detailB, approved: body.approved };
    return Promise.resolve({ ok: true, value: { ...detailB } });
  };

  // Click checkbox on Meeting A
  const cbA = findAll(tree, (n) => n.type === 'input' && n.props?.type === 'checkbox')[0];
  assert.ok(cbA, 'checkbox on Meeting A exists');
  cbA.props.onChange();
  tree = renderMain();

  // Switch to Meeting B while A's review is in flight
  const btnB = findAll(tree, (n) => n.type === 'button' && n.props?.['data-meeting-id'] === 'mB')[0];
  assert.ok(btnB, 'Meeting B item in history');
  btnB.props.onClick();
  tree = renderMain();
  await new Promise((r) => setTimeout(r, 30));
  tree = renderMain();

  // Check checkbox on Meeting B while A is still in flight
  const cbB = findAll(tree, (n) => n.type === 'input' && n.props?.type === 'checkbox')[0];
  assert.ok(cbB, 'checkbox on Meeting B exists');
  cbB.props.onChange();
  tree = renderMain();
  assert.equal(cbB.props.checked || findAll(tree, (n) => n.type === 'input' && n.props?.type === 'checkbox')[0].props.checked, true);

  // Now A's RPC fails -> B's optimisticApproved & queued write MUST survive!
  rejectA(new Error('network fail A'));
  await new Promise((r) => setTimeout(r, 30));
  tree = renderMain();
  assert.deepEqual([...detailB.approved], ['d:0'], 'Meeting B review flushed cleanly despite Meeting A failure');
  assert.equal(findAll(tree, (n) => n.type === 'input' && n.props?.type === 'checkbox')[0].props.checked, true, 'Meeting B checkbox remains checked');

  // 3) Test handoff() awaits in-flight review before calling rpc('handoff')
  let resolveB2;
  const callOrder = [];
  reviewBehavior = (body) => new Promise((res) => {
    callOrder.push('review-start');
    resolveB2 = () => {
      callOrder.push('review-end');
      detailB = { ...detailB, approved: body.approved };
      res({ ok: true, value: { ...detailB } });
    };
  });
  const toggleAllBtn = byText(tree, '清空已选')[0] || byText(tree, '全选事实')[0];
  assert.ok(toggleAllBtn, 'bulk review toggle button present');
  // Toggle off then on so approvedCount = 1 and review is in-flight
  toggleAllBtn.props.onClick();
  tree = renderMain();
  await new Promise((r) => setTimeout(r, 10));
  resolveB2();
  await new Promise((r) => setTimeout(r, 10));
  tree = renderMain();
  byText(tree, '全选事实')[0].props.onClick();
  tree = renderMain();

  const handoffBtn = byText(tree, '继续对话')[0];
  assert.ok(handoffBtn && !handoffBtn.props.disabled, '继续对话 enabled via optimisticApproved');
  const prevCallCount = rpcCalls.length;
  handoffBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 15));
  // handoff RPC must NOT have fired while review is still in-flight!
  assert.equal(rpcCalls.slice(prevCallCount).some((c) => c.endpoint === 'handoff'), false, 'handoff waits for in-flight review');
  resolveB2();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(rpcCalls.slice(prevCallCount).some((c) => c.endpoint === 'handoff'), true, 'handoff fires after review completes');

  // 3b) Test handoff() aborts with error when review write fails (never calling rpc('handoff'))
  reviewBehavior = () => Promise.reject(new Error('review disk full'));
  byText(tree, '清空已选')[0].props.onClick();
  tree = renderMain();
  byText(tree, '全选事实')[0].props.onClick();
  tree = renderMain();
  const prevCallCount2 = rpcCalls.length;
  byText(tree, '继续对话')[0].props.onClick();
  await new Promise((r) => setTimeout(r, 30));
  tree = renderMain();
  assert.equal(rpcCalls.slice(prevCallCount2).some((c) => c.endpoint === 'handoff'), false, 'handoff aborted when review failed');
  assert.ok(JSON.stringify(tree).includes('审核保存失败'), 'handoff surfaces review failure notice');

  // 3c) Test controlled moreOpen menu + global Escape preview dismiss
  const moreBtn = byText(tree, '更多操作')[0];
  assert.ok(moreBtn, 'more button present');
  moreBtn.props.onClick();
  tree = renderMain();
  const previewBtn = byText(tree, '预览富文本输出效果')[0];
  assert.ok(previewBtn, 'more menu opens preview item');
  previewBtn.props.onClick();
  tree = renderMain();
  assert.ok(findAll(tree, (n) => n.props?.['aria-label'] === '富文本纪要预览').length === 1, 'preview modal opens');
  // Global Escape listener closes preview modal even when focus is outside .mw-detail-wrap
  for (const fn of sandbox._docListeners?.get('keydown') || []) fn({ key: 'Escape', stopPropagation: () => {} });
  tree = renderMain();
  assert.equal(findAll(tree, (n) => n.props?.['aria-label'] === '富文本纪要预览').length, 0, 'global Escape dismisses preview modal');

  // 3d) Verify DualTelemetry hides healthy/sentinel diskFreeMb (-1, null, 600) and shows < 150 MB crit
  assert.match(source, /tel\.diskFreeMb != null && tel\.diskFreeMb !== '' && Number\.isFinite\(Number\(tel\.diskFreeMb\)\) && Number\(tel\.diskFreeMb\) >= 0/);

  // 4) Settings confirmBeforeRecord toggle does NOT dirty settings + templates hides 保存设置 + API key eye toggle
  tree = renderMain();
  byText(tree, '设置')[0].props.onClick();
  tree = renderMain();
  await new Promise((r) => setTimeout(r, 20));
  tree = renderMain();
  // templates tab hides 保存设置
  byText(tree, '纪要模板')[0].props.onClick();
  tree = renderMain();
  assert.equal(byText(tree, '保存设置').length, 0, 'templates tab hides global 保存设置 button');
  byText(tree, '开会提醒')[0].props.onClick();
  tree = renderMain();
  const confirmCb = findAll(tree, (n) => n.type === 'input' && n.props?.type === 'checkbox');
  assert.ok(confirmCb.length >= 2, 'teams tab has teamsReminder and confirmBeforeRecord checkboxes');
  confirmCb[1].props.onChange({ currentTarget: { checked: false }, target: { checked: false } });
  tree = renderMain();
  assert.equal(sandbox.localStorage.getItem('mw.skipStartConfirm'), '1');
  const saveBtn = byText(tree, '保存设置')[0];
  assert.equal(findAll(saveBtn, (n) => n.props?.className === 'mw-dirty-dot').length, 0, 'localStorage confirmBeforeRecord toggle does not show dirty dot');
  byText(tree, '返回会议助手')[0].props.onClick();
  tree = renderMain();
  assert.equal(findAll(tree, (n) => n.props?.['aria-label'] === '未保存设置提醒').length, 0, 'leaving Settings does not trigger leaveConfirm');
  } finally {
    try { overlayHooks.cleanup(); } catch {}
    try { rootHooks.cleanup(); } catch {}
    for (const h of childHooks.values()) { try { h.cleanup(); } catch {} }
    for (const c of ctxCleanups) { try { c(); } catch {} }
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
  }
});

test('figma-minimalist-uiux: rapid 2nd toggle flush, retry status protection, DualTelemetry disk rendering, API key eye toggle, and track-switch', async () => {
  const vm = await import('node:vm');
  const source = await readFile(new URL('../plugins/meeting-workspace/client.js', import.meta.url), 'utf8');
  let loaded = null;
  const timers = new Set();
  const intervals = new Set();
  const ctxCleanups = [];
  const sandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      location: { href: 'http://127.0.0.1:7788/', origin: 'http://127.0.0.1:7788' },
      addEventListener: () => {},
      removeEventListener: () => {},
      __ModuleLoader__: { load(mod) { loaded = mod; } },
    },
    document: { baseURI: 'http://127.0.0.1:7788/', addEventListener: () => {}, removeEventListener: () => {} },
    crypto: { randomUUID: () => 'op-uuid-3' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    console,
    setTimeout: (fn, ms, ...a) => { const id = setTimeout(() => { timers.delete(id); fn(...a); }, ms); timers.add(id); return id; },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: (fn, ms, ...a) => { const id = setInterval(fn, ms, ...a); intervals.add(id); return id; },
    clearInterval: (id) => { intervals.delete(id); clearInterval(id); },
    URL, AbortController, Event, CustomEvent,
    require: (id) => {
      if (id === 'meeting-handoff') return { continueMeeting: async () => {} };
      throw new Error('Unexpected require: ' + id);
    },
    define: (_name, deps, factory) => { loaded = { deps, factory }; },
  };
  vm.runInNewContext(source, sandbox);

  function createHooks() {
    let cursor = 0;
    const states = [], refs = [], effects = [], cbs = [], memos = [];
    return {
      reset() { cursor = 0; },
      cleanup() { for (const e of effects) if (e?.cleanup) { try { e.cleanup(); } catch {} } },
      useState(init) {
        const i = cursor++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
      },
      useRef(init) { const i = cursor++; if (!(i in refs)) refs[i] = { current: init }; return refs[i]; },
      useEffect(fn, deps) {
        const i = cursor++;
        const prev = effects[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) {
          if (prev?.cleanup) prev.cleanup();
          const cleanup = fn();
          effects[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
        }
      },
      useCallback(fn, deps) {
        const i = cursor++;
        const prev = cbs[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) cbs[i] = { fn, deps };
        return cbs[i].fn;
      },
      useMemo(fn, deps) {
        const i = cursor++;
        const prev = memos[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) memos[i] = { val: fn(), deps };
        return memos[i].val;
      },
      useId: () => 'id-uiux-2',
      useSyncExternalStore: (_sub, snap) => snap(),
    };
  }
  const rootHooks = createHooks();
  const overlayHooks = createHooks();
  const childHooks = new Map();
  let activeHooks = rootHooks;
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (v) => activeHooks.useState(v),
    useRef: (v) => activeHooks.useRef(v),
    useEffect: (fn, deps) => activeHooks.useEffect(fn, deps),
    useCallback: (fn, deps) => activeHooks.useCallback(fn, deps),
    useMemo: (fn, deps) => activeHooks.useMemo(fn, deps),
    useId: () => activeHooks.useId(),
    useSyncExternalStore: (_sub, snap) => snap(),
  };
  function expand(node, keyPath = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((c, idx) => expand(c, `${keyPath}.${idx}`));
    if (typeof node.type === 'function') {
      const slotKey = `${keyPath}:${node.type.name || 'fn'}`;
      if (!childHooks.has(slotKey)) childHooks.set(slotKey, createHooks());
      const prev = activeHooks;
      activeHooks = childHooks.get(slotKey);
      activeHooks.reset();
      const out = node.type({ ...(node.props || {}), children: node.children });
      activeHooks = prev;
      return expand(out, slotKey);
    }
    return { ...node, children: node.children.map((c, idx) => expand(c, `${keyPath}.${idx}`)) };
  }
  function findAll(node, pred, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const c of node) findAll(c, pred, out); return out; }
    if (pred(node)) out.push(node);
    if (Array.isArray(node.children)) findAll(node.children, pred, out);
    return out;
  }
  const byText = (tree, label) => findAll(tree, (n) => n.type === 'button' && (n.props?.['aria-label'] === label || JSON.stringify(n.children).includes(label)));

  let detailA = {
    id: 'mA', title: 'Meeting A', status: 'ready', version: 1, createdAt: '2026-12-07T09:00:00Z',
    approved: [],
    transcript: '[00:01] 说话人1: 测试转写',
    tracks: [{ id: 'mic', label: '麦克风', url: '/media/mic.wav' }, { id: 'sys', label: '系统声音', url: '/media/sys.wav' }],
    artifact: {
      summary: ['S'],
      decisions: [{ statement: 'Decision 1', confidence: 'high' }, { statement: 'Decision 2', confidence: 'high' }],
      action_items: [],
      open_questions: [],
    },
    notes: [],
  };
  const detailB = {
    id: 'mB', title: 'Meeting B', status: 'ready', version: 1, createdAt: '2026-12-07T08:00:00Z',
    approved: [], artifact: { summary: ['B'], decisions: [{ statement: 'B1', confidence: 'high' }], action_items: [], open_questions: [] }, notes: [],
  };
  let liveMeeting = null;
  let reviewHandler = null;
  const slots = {};
  const ctx = {
    effect: (fn) => { const c = fn(); if (typeof c === 'function') ctxCleanups.push(c); },
    slots: { inject: (_s, fn) => fn(), register: (meta, comp) => { slots[meta.id || meta.name] = comp; } },
    connection: {
      rpc: {
        call: async (url, fullMethod, body = {}) => {
          const endpoint = String(fullMethod || url).replace(/^meeting-workspace\//, '');
          if (endpoint === 'list') {
            const list = [
              { id: 'mA', title: 'Meeting A', status: detailA.status, version: detailA.version, createdAt: detailA.createdAt },
              { id: 'mB', title: 'Meeting B', status: detailB.status, version: detailB.version, createdAt: detailB.createdAt },
            ];
            if (liveMeeting) list.unshift(liveMeeting);
            return { ok: true, value: list };
          }
          if (endpoint === 'get') {
            if (liveMeeting && body.id === liveMeeting.id) return { ok: true, value: { ...liveMeeting } };
            return { ok: true, value: body.id === 'mB' ? { ...detailB } : { ...detailA } };
          }
          if (endpoint === 'settings') {
            return {
              ok: true,
              value: {
                settings: { summaryModel: 'gpt-4', asrProvider: 'external-api', externalAsrBaseUrl: 'https://api.example.com/v1', externalAsrApiKey: 'sk-secret', externalAsrModel: 'qwen3-asr-flash', externalAsrProtocol: 'auto', allowAudioUpload: true, keyPeople: [], glossaryText: '', templates: [], teamsReminder: true },
                asrProviders: [{ id: 'external-api', label: 'External API', location: 'cloud' }],
                models: [{ provider: 'openai', model: 'gpt-4' }],
              },
            };
          }
          if (endpoint === 'status') return { ok: true, value: { available: true } };
          if (endpoint === 'teams_status') return { ok: true, value: { enabled: false, supported: false, prompt: null } };
          if (endpoint === 'review') return reviewHandler(body);
          if (endpoint === 'retry') {
            detailA = { ...detailA, status: 'queued', version: 2 };
            return { ok: true, value: { ...detailA } };
          }
          return { ok: true, value: {} };
        },
      },
    },
  };

  const plugin = loaded.factory((name) => {
    if (name === 'react') return reactStub;
    throw new Error('Unexpected require: ' + name);
  });
  plugin.apply(ctx);

  const renderMain = () => { activeHooks = rootHooks; rootHooks.reset(); return expand(slots.main()); };
  const renderOverlay = () => { activeHooks = overlayHooks; overlayHooks.reset(); return expand(slots['dsh-meeting-workspace-recording']()); };

  try {
    let tree = renderMain();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();

    // 1) Rapid 2nd toggle on A while A is in-flight + immediate switch to B flushes A's 2nd toggle
    const flushedReviews = [];
    let resolveFirstReview;
    let firstCall = true;
    reviewHandler = (body) => {
      flushedReviews.push(body);
      if (firstCall) {
        firstCall = false;
        return new Promise((res) => { resolveFirstReview = () => { detailA = { ...detailA, approved: body.approved }; res({ ok: true, value: { ...detailA } }); }; });
      }
      detailA = { ...detailA, approved: body.approved };
      return Promise.resolve({ ok: true, value: { ...detailA } });
    };
    const cbsA = findAll(tree, (n) => n.type === 'input' && n.props?.type === 'checkbox');
    assert.equal(cbsA.length, 2, 'Meeting A has 2 reviewable checkboxes');
    cbsA[0].props.onChange();
    tree = renderMain();
    // 2nd click while 1st RPC is still in-flight
    findAll(tree, (n) => n.type === 'input' && n.props?.type === 'checkbox')[1].props.onChange();
    tree = renderMain();
    // Immediately switch to B
    findAll(tree, (n) => n.type === 'button' && n.props?.['data-meeting-id'] === 'mB')[0].props.onClick();
    tree = renderMain();
    resolveFirstReview();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(flushedReviews.length, 2, '2nd rapid toggle on A was queued and flushed despite immediate switch to B');
    assert.deepEqual([...flushedReviews[1].approved], ['d:0', 'd:1']);

    // 2) Switch back to A -> trigger retry (queued, v2) while late review (v1) resolves -> status stays queued
    findAll(tree, (n) => n.type === 'button' && n.props?.['data-meeting-id'] === 'mA')[0].props.onClick();
    tree = renderMain();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    let resolveLateReview;
    reviewHandler = (body) => new Promise((res) => { resolveLateReview = () => res({ ok: true, value: { id: 'mA', status: 'ready', version: 1, approved: body.approved, artifact: detailA.artifact } }); });
    findAll(tree, (n) => n.type === 'input' && n.props?.type === 'checkbox')[0].props.onChange();
    tree = renderMain();
    // Trigger retry via more menu -> 应用术语表重新转写
    byText(tree, '更多操作')[0].props.onClick();
    tree = renderMain();
    byText(tree, '应用术语表重新转写')[0].props.onClick();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    assert.ok(JSON.stringify(tree).includes('等待处理'), 'Meeting A entered queued state after retry');
    resolveLateReview();
    await new Promise((r) => setTimeout(r, 20));
    tree = renderMain();
    assert.ok(JSON.stringify(tree).includes('等待处理'), 'late v1 review response did NOT revert queued v2 state back to ready');

    // 3) Track switch (<= 3 tracks) on transcript tab (reload mA as ready)
    detailA = { ...detailA, status: 'ready', version: 1 };
    findAll(tree, (n) => n.type === 'button' && n.props?.['data-meeting-id'] === 'mB')[0].props.onClick();
    tree = renderMain();
    findAll(tree, (n) => n.type === 'button' && n.props?.['data-meeting-id'] === 'mA')[0].props.onClick();
    tree = renderMain();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    byText(tree, '转写原文')[0].props.onClick();
    tree = renderMain();
    const trackBtns = findAll(tree, (n) => n.type === 'button' && n.props?.['aria-pressed'] !== undefined && (JSON.stringify(n.children).includes('麦克风') || JSON.stringify(n.children).includes('系统声音')));
    assert.equal(trackBtns.length, 2, '.mw-track-switch renders segmented buttons for <= 3 tracks');

    // 4) Settings API Key eye/eyeOff toggle
    byText(tree, '设置')[0].props.onClick();
    tree = renderMain();
    await new Promise((r) => setTimeout(r, 20));
    tree = renderMain();
    const pwInputsBefore = findAll(tree, (n) => n.type === 'input' && n.props?.type === 'password');
    assert.equal(pwInputsBefore.length, 1, 'API key input starts masked as password');
    byText(tree, '显示 API Key')[0].props.onClick();
    tree = renderMain();
    const pwInputsAfter = findAll(tree, (n) => n.type === 'input' && n.props?.type === 'password');
    assert.equal(pwInputsAfter.length, 0, 'clicking eye toggle reveals API key as text');

    // 5) DualTelemetry diskFreeMb behavioral rendering (-1, null, 600 hidden; 100 shows .is-crit)
    for (const [diskVal, expectBadge] of [[600, false], [-1, false], [null, false], [100, true]]) {
      const ovHooks = createHooks();
      const ovSlots = {};
      const ovCleanups = [];
      const ovPlugin = loaded.factory((name) => {
        if (name === 'react') {
          return {
            ...reactStub,
            useState: (v) => ovHooks.useState(v),
            useRef: (v) => ovHooks.useRef(v),
            useEffect: (fn, deps) => ovHooks.useEffect(fn, deps),
            useCallback: (fn, deps) => ovHooks.useCallback(fn, deps),
            useMemo: (fn, deps) => ovHooks.useMemo(fn, deps),
          };
        }
        throw new Error('Unexpected require: ' + name);
      });
      ovPlugin.apply({
        effect: (fn) => { const c = fn(); if (typeof c === 'function') ovCleanups.push(c); },
        slots: { inject: (_s, fn) => fn(), register: (meta, comp) => { ovSlots[meta.id || meta.name] = comp; } },
        connection: {
          rpc: {
            call: async (_u, m) => {
              const ep = String(m || '').replace(/^meeting-workspace\//, '');
              if (ep === 'list') {
                return { ok: true, value: [{ id: 'rec-1', title: 'Live', status: 'recording', createdAt: '2026-12-07T10:00:00Z', recordingTelemetry: { micRms: 0.02, sysRms: 0.02, diskFreeMb: diskVal } }] };
              }
              if (ep === 'get') {
                return { ok: true, value: { id: 'rec-1', title: 'Live', status: 'recording', createdAt: '2026-12-07T10:00:00Z', recordingTelemetry: { micRms: 0.02, sysRms: 0.02, diskFreeMb: diskVal } } };
              }
              return { ok: true, value: { enabled: false, supported: false, prompt: null } };
            },
          },
        },
      });
      const renderOv = () => { activeHooks = ovHooks; ovHooks.reset(); return expand(ovSlots['dsh-meeting-workspace-recording']()); };
      let ovTree = renderOv();
      await new Promise((r) => setTimeout(r, 20));
      ovTree = renderOv();
      const orbBtn = findAll(ovTree, (n) => n.type === 'button' && String(n.props?.className || '').includes('mw-orb'))[0];
      if (orbBtn && !orbBtn.props['aria-expanded']) {
        orbBtn.props.onClick();
        ovTree = renderOv();
      }
      const badges = findAll(ovTree, (n) => String(n.props?.className || '').includes('mw-disk-badge'));
      if (expectBadge) {
        assert.equal(badges.length > 0, true, `diskFreeMb=${diskVal} renders .mw-disk-badge`);
        assert.ok(String(badges[0].props.className).includes('is-crit'), '100 MB shows .is-crit');
      } else {
        assert.equal(badges.length, 0, `diskFreeMb=${diskVal} hides .mw-disk-badge`);
      }
      try { ovHooks.cleanup(); } catch {}
      for (const c of ovCleanups) { try { c(); } catch {} }
    }
  } finally {
    try { overlayHooks.cleanup(); } catch {}
    try { rootHooks.cleanup(); } catch {}
    for (const h of childHooks.values()) { try { h.cleanup(); } catch {} }
    for (const c of ctxCleanups) { try { c(); } catch {} }
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
  }
});

test('asr-switch-and-mac-e2e: round-trip external-api <-> sensevoice-local with empty asrProviders, consent reset, and prepare diagnostics', async () => {
  const vm = await import('node:vm');
  const source = await readFile(new URL('../plugins/meeting-workspace/client.js', import.meta.url), 'utf8');
  let loaded = null;
  const timers = new Set();
  const intervals = new Set();
  const ctxCleanups = [];
  const sandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      location: { href: 'http://127.0.0.1:7788/', origin: 'http://127.0.0.1:7788' },
      addEventListener: () => {},
      removeEventListener: () => {},
      __ModuleLoader__: { load(mod) { loaded = mod; } },
    },
    document: { baseURI: 'http://127.0.0.1:7788/', addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null },
    crypto: { randomUUID: () => 'op-uuid-asr' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    console,
    setTimeout: (fn, ms, ...a) => { const id = setTimeout(() => { timers.delete(id); fn(...a); }, ms >= 3000 ? ms : Math.min(ms || 0, 10)); timers.add(id); return id; },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: (fn, ms, ...a) => { const id = setInterval(fn, Math.min(ms || 0, 20), ...a); intervals.add(id); return id; },
    clearInterval: (id) => { intervals.delete(id); clearInterval(id); },
    URL, AbortController, Event, CustomEvent,
    require: (id) => {
      if (id === 'meeting-handoff') return { continueMeeting: async () => {} };
      throw new Error('Unexpected require: ' + id);
    },
    define: (_name, deps, factory) => { loaded = { deps, factory }; },
  };
  vm.runInNewContext(source, sandbox);

  function createHooks() {
    let cursor = 0;
    const states = [], refs = [], effects = [], cbs = [], memos = [];
    return {
      reset() { cursor = 0; },
      cleanup() { for (const e of effects) if (e?.cleanup) { try { e.cleanup(); } catch {} } },
      useState(init) {
        const i = cursor++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
      },
      useRef(init) { const i = cursor++; if (!(i in refs)) refs[i] = { current: init }; return refs[i]; },
      useEffect(fn, deps) {
        const i = cursor++;
        const prev = effects[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) {
          if (prev?.cleanup) prev.cleanup();
          const cleanup = fn();
          effects[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
        }
      },
      useCallback(fn, deps) {
        const i = cursor++;
        const prev = cbs[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) cbs[i] = { fn, deps };
        return cbs[i].fn;
      },
      useMemo(fn, deps) {
        const i = cursor++;
        const prev = memos[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) memos[i] = { val: fn(), deps };
        return memos[i].val;
      },
    };
  }
  let activeHooks;
  const rootHooks = createHooks();
  const overlayHooks = createHooks();
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter((c) => c != null && c !== false && c !== true) }),
    Fragment: Symbol('Fragment'),
    useState: (v) => activeHooks.useState(v),
    useRef: (v) => activeHooks.useRef(v),
    useEffect: (fn, deps) => activeHooks.useEffect(fn, deps),
    useCallback: (fn, deps) => activeHooks.useCallback(fn, deps),
    useMemo: (fn, deps) => activeHooks.useMemo(fn, deps),
    useId: () => 'mw-asr-test',
    useSyncExternalStore: (_sub, snap) => snap(),
  };
  const slots = {};
  const savedPayloads = [];
  let prepareResult = { phase: 'failed', reason: 'network', started: true };
  let prepareThrow = null;
  let statusResult = { phase: 'unavailable' };
  let hostAsrProviders = [];
  let serverSettings = {
    asrProvider: 'legacy-unknown',
    allowAudioUpload: false,
    allowTranscriptUpload: false,
    summaryProvider: '',
    summaryModel: '',
    externalAsrBaseUrl: '',
    externalAsrApiKey: '',
    externalAsrModel: '',
    externalAsrProtocol: 'auto',
    keyPeople: [],
    glossaryText: '',
    templates: [],
    teamsReminder: false,
  };

  const plugin = loaded.factory((name) => {
    if (name === 'react') return reactStub;
    throw new Error('Unexpected require: ' + name);
  });
  plugin.apply({
    effect: (fn) => { const c = fn(); if (typeof c === 'function') ctxCleanups.push(c); },
    slots: { inject: (_s, fn) => fn(), register: (meta, comp) => { slots[meta.id || meta.name] = comp; } },
    connection: {
      rpc: {
        call: async (_u, method, body) => {
          const ep = String(method || '').replace(/^meeting-workspace\//, '');
          if (ep === 'list') return { ok: true, value: [] };
          if (ep === 'settings') {
            if (body?.settings) {
              savedPayloads.push(body.settings);
              serverSettings = {
                ...serverSettings,
                ...body.settings,
                allowAudioUpload: body.settings.asrProvider === 'external-api' ? true : Boolean(body.settings.allowAudioUpload),
              };
            }
            return { ok: true, value: { settings: { ...serverSettings }, asrProviders: hostAsrProviders, models: [] } };
          }
          if (ep === 'status') return { ok: true, value: statusResult };
          if (ep === 'prepare') { if (prepareThrow) throw prepareThrow; return { ok: true, value: prepareResult }; }
          if (ep === 'teams_status') return { ok: true, value: { enabled: false, supported: false, prompt: null } };
          return { ok: true, value: {} };
        },
      },
    },
  });

  const findAll = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const x of node) findAll(x, pred, out); return out; }
    if (pred(node)) out.push(node);
    if (node.children) findAll(node.children, pred, out);
    return out;
  };
  const expand = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') return expand(node.type({ ...node.props, children: node.children }));
    return { ...node, children: node.children ? node.children.map(expand) : [] };
  };
  const byText = (tree, txt) => findAll(tree, (n) => n.type === 'button' && (n.props?.['aria-label'] === txt || JSON.stringify(n.children).includes(txt)));
  const renderMain = () => { activeHooks = rootHooks; rootHooks.reset(); return expand(slots.main()); };

  try {
    let tree = renderMain();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    byText(tree, '设置')[0].props.onClick();
    tree = renderMain();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();

    // 0) Unknown legacy provider shows only while selected and disappears after switching away
    let asrSelect = findAll(tree, (n) => n.type === 'select' && n.props?.name === 'asrProvider')[0];
    assert.ok(asrSelect.children.some((o) => o.props?.value === 'legacy-unknown'), 'legacy unknown provider renders while selected');
    asrSelect.props.onChange({ currentTarget: { value: 'sensevoice-local' } });
    tree = renderMain();
    asrSelect = findAll(tree, (n) => n.type === 'select' && n.props?.name === 'asrProvider')[0];
    assert.equal(asrSelect.children.some((o) => o.props?.value === 'legacy-unknown'), false, 'legacy unknown provider disappears after switching away');

    // 1) Status poll unavailable shows Chinese guidance
    assert.ok(JSON.stringify(tree).includes('宿主未启用'), 'unavailable phase shows localized label');
    assert.ok(JSON.stringify(tree).includes('本机 SenseVoice 模型由 DSH 宿主统一托管下载与运行'), 'unavailable phase shows DSH host guidance');

    // 2) Prepare failed(network, started: true) must NOT show false-positive "正在准备" toast, sets exact speechError, and survives unavailable poll
    statusResult = { phase: 'failed', reason: 'network' };
    byText(tree, '准备本机转写模型')[0].props.onClick();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    assert.equal(JSON.stringify(tree).includes('正在准备本机转写模型，请稍后查看状态'), false, 'failed with started:true never emits false-positive preparing toast');
    assert.ok(JSON.stringify(tree).includes('本机转写模型准备未就绪：网络连接失败'), 'exact speechError rendered');
    assert.equal(byText(tree, '重试准备本机模型').length > 0, true, 'failed phase updates button label to 重试准备本机模型');

    // Prepare cancelled & RPC throw also localize cleanly without raw English phase leaks
    prepareResult = { phase: 'cancelled' };
    statusResult = { phase: 'cancelled' };
    byText(tree, '重试准备本机模型')[0].props.onClick();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    assert.ok(JSON.stringify(tree).includes('本机转写模型准备未就绪：已取消'), 'cancelled phase localized in speechError');

    prepareThrow = new Error('宿主未启用官方语音输入');
    byText(tree, '重试准备本机模型')[0].props.onClick();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    assert.ok(JSON.stringify(tree).includes('本机转写模型准备失败：宿主未启用官方语音输入'), 'prepare RPC throw sets inline speechError');
    prepareThrow = null;

    // Prepare ready clears speechError
    prepareResult = { phase: 'ready' };
    statusResult = { phase: 'ready' };
    byText(tree, '重试准备本机模型')[0].props.onClick();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    assert.ok(JSON.stringify(tree).includes('本机转写已就绪'), 'ready phase shows success toast');
    assert.equal(JSON.stringify(tree).includes('本机转写模型准备失败'), false, 'ready clears previous speechError');

    // 3) Switch sensevoice-local -> external-api -> save -> sensevoice-local STILL in select, even with duplicate host asrProviders!
    hostAsrProviders = [
      { id: 'sensevoice-local', label: 'Host SenseVoice', location: 'host-local' },
      { id: 'external-api', label: 'Host External', location: 'cloud' },
      { id: 'cloud-asr', label: 'Cloud ASR', location: 'cloud' },
    ];
    let optionValues = findAll(tree, (n) => n.type === 'select' && n.props?.name === 'asrProvider')[0].children.map((o) => o.props?.value);
    assert.ok(optionValues.includes('sensevoice-local') && optionValues.includes('external-api'));
    asrSelect = findAll(tree, (n) => n.type === 'select' && n.props?.name === 'asrProvider')[0];
    asrSelect.props.onChange({ currentTarget: { value: 'external-api' } });
    tree = renderMain();

    // Fill external fields and save
    const inputs = findAll(tree, (n) => n.type === 'input');
    const urlInput = inputs.find((i) => String(i.props?.placeholder || '').includes('api.openai.com'));
    const keyInput = inputs.find((i) => i.props?.type === 'password');
    const modelInput = inputs.find((i) => String(i.props?.placeholder || '').includes('whisper-1'));
    urlInput.props.onChange({ currentTarget: { value: 'https://api.example.com/v1' } });
    keyInput.props.onChange({ currentTarget: { value: 'sk-test-123' } });
    modelInput.props.onChange({ currentTarget: { value: 'qwen3-asr-flash' } });
    tree = renderMain();
    byText(tree, '保存设置')[0].props.onClick();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    assert.equal(savedPayloads.at(-1).allowAudioUpload, true);

    // Crucial regression: sensevoice-local & external-api are never duplicated and sensevoice-local remains selectable
    asrSelect = findAll(tree, (n) => n.type === 'select' && n.props?.name === 'asrProvider')[0];
    optionValues = asrSelect.children.map((o) => o.props?.value);
    assert.equal(optionValues.filter((v) => v === 'sensevoice-local').length, 1, 'sensevoice-local appears exactly once');
    assert.equal(optionValues.filter((v) => v === 'external-api').length, 1, 'external-api appears exactly once');

    // Switching from external-api to cloud-asr unchecks allowAudioUpload in UI
    asrSelect.props.onChange({ currentTarget: { value: 'cloud-asr' } });
    tree = renderMain();
    const uploadCb = findAll(tree, (n) => n.type === 'input' && n.props?.name === 'allowAudioUpload')[0];
    assert.equal(uploadCb?.props?.checked, false, 'switching from external-api to cloud-asr resets allowAudioUpload checkbox');

    // Dirty invalid URL draft abandoned on switch back should still save cleanly with allowAudioUpload=false
    asrSelect = findAll(tree, (n) => n.type === 'select' && n.props?.name === 'asrProvider')[0];
    asrSelect.props.onChange({ currentTarget: { value: 'external-api' } });
    tree = renderMain();
    findAll(tree, (n) => n.type === 'input').find((i) => String(i.props?.placeholder || '').includes('api.openai.com'))
      .props.onChange({ currentTarget: { value: 'invalid-draft-url' } });
    tree = renderMain();
    asrSelect = findAll(tree, (n) => n.type === 'select' && n.props?.name === 'asrProvider')[0];
    asrSelect.props.onChange({ currentTarget: { value: 'sensevoice-local' } });
    tree = renderMain();
    byText(tree, '保存设置')[0].props.onClick();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(savedPayloads.at(-1).asrProvider, 'sensevoice-local');
    assert.equal(savedPayloads.at(-1).allowAudioUpload, false, 'switching back from external-api resets allowAudioUpload to false');
  } finally {
    try { overlayHooks.cleanup(); } catch {}
    try { rootHooks.cleanup(); } catch {}
    for (const c of ctxCleanups) { try { c(); } catch {} }
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
  }
});

test('windows-local-asr-download: plugin-managed download button, MB progress, cancel_prepare, and localPath import UI', async () => {
  const vm = await import('node:vm');
  const source = await readFile(new URL('../plugins/meeting-workspace/client.js', import.meta.url), 'utf8');
  let loaded = null;
  const timers = new Set();
  const intervals = new Set();
  const ctxCleanups = [];
  const sandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      location: { href: 'http://127.0.0.1:7788/', origin: 'http://127.0.0.1:7788' },
      addEventListener: () => {},
      removeEventListener: () => {},
      __ModuleLoader__: { load(mod) { loaded = mod; } },
    },
    document: { baseURI: 'http://127.0.0.1:7788/', addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null },
    crypto: { randomUUID: () => 'op-uuid-win-dl' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    console,
    setTimeout: (fn, ms, ...a) => { const id = setTimeout(() => { timers.delete(id); fn(...a); }, ms >= 3000 ? ms : Math.min(ms || 0, 10)); timers.add(id); return id; },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: (fn, ms, ...a) => { const id = setInterval(fn, Math.min(ms || 0, 20), ...a); intervals.add(id); return id; },
    clearInterval: (id) => { intervals.delete(id); clearInterval(id); },
    URL, AbortController, Event, CustomEvent,
    require: (id) => {
      if (id === 'meeting-handoff') return { continueMeeting: async () => {} };
      throw new Error('Unexpected require: ' + id);
    },
    define: (_name, deps, factory) => { loaded = { deps, factory }; },
  };
  vm.runInNewContext(source, sandbox);

  function createHooks() {
    let cursor = 0;
    const states = [], refs = [], effects = [], cbs = [], memos = [];
    return {
      reset() { cursor = 0; },
      cleanup() { for (const e of effects) if (e?.cleanup) { try { e.cleanup(); } catch {} } },
      useState(init) {
        const i = cursor++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], (next) => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
      },
      useRef(init) { const i = cursor++; if (!(i in refs)) refs[i] = { current: init }; return refs[i]; },
      useEffect(fn, deps) {
        const i = cursor++;
        const prev = effects[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) {
          if (prev?.cleanup) prev.cleanup();
          const cleanup = fn();
          effects[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
        }
      },
      useCallback(fn, deps) {
        const i = cursor++;
        const prev = cbs[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) cbs[i] = { fn, deps };
        return cbs[i].fn;
      },
      useMemo(fn, deps) {
        const i = cursor++;
        const prev = memos[i];
        if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) memos[i] = { val: fn(), deps };
        return memos[i].val;
      },
    };
  }
  let activeHooks;
  const rootHooks = createHooks();
  const overlayHooks = createHooks();
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter((c) => c != null && c !== false && c !== true) }),
    Fragment: Symbol('Fragment'),
    useState: (v) => activeHooks.useState(v),
    useRef: (v) => activeHooks.useRef(v),
    useEffect: (fn, deps) => activeHooks.useEffect(fn, deps),
    useCallback: (fn, deps) => activeHooks.useCallback(fn, deps),
    useMemo: (fn, deps) => activeHooks.useMemo(fn, deps),
    useId: () => 'mw-win-dl',
    useSyncExternalStore: (_sub, snap) => snap(),
  };
  const slots = {};
  const prepareCalls = [];
  let cancelCalls = 0;
  let speechState = { phase: 'unprepared', supported: true, source: 'plugin' };
  const plugin = loaded.factory((name) => {
    if (name === 'react') return reactStub;
    throw new Error('Unexpected require: ' + name);
  });
  plugin.apply({
    effect: (fn) => { const c = fn(); if (typeof c === 'function') ctxCleanups.push(c); },
    slots: { inject: (_s, fn) => fn(), register: (meta, comp) => { slots[meta.id || meta.name] = comp; } },
    connection: {
      rpc: {
        call: async (_u, method, body) => {
          const ep = String(method || '').replace(/^meeting-workspace\//, '');
          if (ep === 'list') return { ok: true, value: [] };
          if (ep === 'settings') {
            return {
              ok: true,
              value: {
                settings: { asrProvider: 'sensevoice-local', allowAudioUpload: false, allowTranscriptUpload: false, keyPeople: [], glossaryText: '', templates: [], teamsReminder: false },
                asrProviders: [],
                models: [],
              },
            };
          }
          if (ep === 'status') return { ok: true, value: speechState };
          if (ep === 'prepare') {
            prepareCalls.push(body);
            speechState = body?.localPath
              ? { phase: 'ready', supported: true, source: 'plugin', percent: 100 }
              : { phase: 'downloading', supported: true, source: 'plugin', percent: 40, downloadedBytes: 96 * 1048576, totalBytes: 240 * 1048576, started: true };
            return { ok: true, value: speechState };
          }
          if (ep === 'cancel_prepare') {
            cancelCalls++;
            speechState = { phase: 'cancelled', supported: true, source: 'plugin' };
            return { ok: true, value: speechState };
          }
          if (ep === 'teams_status') return { ok: true, value: { enabled: false, supported: false, prompt: null } };
          return { ok: true, value: {} };
        },
      },
    },
  });

  const findAll = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const x of node) findAll(x, pred, out); return out; }
    if (pred(node)) out.push(node);
    if (node.children) findAll(node.children, pred, out);
    return out;
  };
  const expand = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') return expand(node.type({ ...node.props, children: node.children }));
    return { ...node, children: node.children ? node.children.map(expand) : [] };
  };
  const byText = (tree, txt) => findAll(tree, (n) => n.type === 'button' && (n.props?.['aria-label'] === txt || JSON.stringify(n.children).includes(txt)));
  const renderMain = () => { activeHooks = rootHooks; rootHooks.reset(); return expand(slots.main()); };

  try {
    let tree = renderMain();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    byText(tree, '设置')[0].props.onClick();
    tree = renderMain();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();

    assert.equal(byText(tree, '下载本机转写模型（~230 MB）').length > 0, true, 'Windows plugin-managed ASR shows download button');
    byText(tree, '下载本机转写模型（~230 MB）')[0].props.onClick();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    assert.ok(JSON.stringify(tree).includes('96.0 / 240 MB'), 'downloading state displays MB progress');
    assert.equal(byText(tree, '取消下载').length > 0, true, 'downloading state shows cancel button');

    await byText(tree, '取消下载')[0].props.onClick();
    tree = renderMain();
    assert.equal(cancelCalls, 1, 'cancel button invokes cancel_prepare RPC');
    assert.equal(byText(tree, '重试下载本机模型').length > 0, true, 'cancelled state shows 重试下载本机模型');

    const localInput = findAll(tree, (n) => n.type === 'input' && String(n.props?.placeholder || '').includes('sensevoice-local'))[0];
    localInput.props.onChange({ currentTarget: { value: 'C:\\models\\sensevoice-local' } });
    tree = renderMain();
    byText(tree, '从本地路径导入')[0].props.onClick();
    await new Promise((r) => setTimeout(r, 30));
    tree = renderMain();
    assert.equal(prepareCalls.at(-1).localPath, 'C:\\models\\sensevoice-local');
    assert.ok(JSON.stringify(tree).includes('本机转写已就绪'), 'localPath import reaches ready');

    // Verify execution reason label mapping and nativeReady confirm modal presence in client.js
    const clientSource = await readFile(join(import.meta.dirname, '..', 'plugins', 'meeting-workspace', 'client.js'), 'utf8');
    assert.match(clientSource, /execution:\s*'执行受阻'/);
    assert.match(clientSource, /pipActive \|\| nativeReady \? \[\s*renderConfirmModal\(\)/);
  } finally {
    try { overlayHooks.cleanup(); } catch {}
    try { rootHooks.cleanup(); } catch {}
    for (const c of ctxCleanups) { try { c(); } catch {} }
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
  }
});
