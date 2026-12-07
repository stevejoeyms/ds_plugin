// DSH rc.5 loads plugin client exports as classic scripts.
window.__ModuleLoader__.load({
  id: 'dsh-meeting-workspace',
  factory(require) {
    const { createElement: h, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } = require('react');
    const ID = 'dsh-meeting-workspace';
    const TITLE = '会议助手';
    const TABS = [['summary', '会议纪要'], ['notes', '会中手记'], ['transcript', '转写原文']];
    const DATES = [['all', '全部'], ['today', '今天'], ['yesterday', '昨天'], ['earlier', '更早']];
    const STATUS = { queued: '等待处理', transcribing: '正在转写', summarizing: '正在生成纪要',
      ready: '已生成', failed: '处理失败', recording: '录音中', paused: '已暂停' };
    const SCENES = { 'meeting-minutes': '通用纪要', 'meeting-requirements-review': '需求评审',
      'meeting-client-discovery': '客户访谈', 'meeting-project-sync': '项目同步', 'meeting-tech-design': '技术方案' };
    const STAMP = /^\s*(?:\[((?:\d+:)?\d+:[0-5]\d)(?:\s*[-–—]\s*(?:\d+:)?\d+:[0-5]\d)?\]|((?:\d+:)?\d+:[0-5]\d)(?=\s))/;
    const processing = (status) => ['queued', 'transcribing', 'summarizing'].includes(status);
    const recording = (status) => status === 'recording' || status === 'paused';
    const rows = (value) => Array.isArray(value) ? value : [];
    const text = (value) => typeof value === 'string' ? value : '';
    const button = (label, props = {}) => h('button', { type: 'button', ...props }, label);
    const message = (error) => error?.message || '操作失败，请重试。';

    function apply(ctx) {
      // Each sidebar list id addresses the matching layout-owned main key.
      const fallback = { current: null };
      const recorder = createRecordingStore(ctx);
      ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: ID },
        () => h(MeetingWorkspace, { ctx, fallback, recorder }))), 'meeting-workspace: main panel');
      ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: ID + '-recording',
      }, () => h(RecordingOverlay, { ctx, recorder }))), 'meeting-workspace: recording overlay');
      ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: ID, order: 65, label: () => TITLE,
      }, MeetingIcon)), 'meeting-workspace: sidebar launcher');
    }

    function MeetingIcon({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('rect', { x: 9, y: 2.5, width: 6, height: 12.5, rx: 3 }),
      h('path', { d: 'M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-3 0h6' }));
    }

    async function call(ctx, endpoint, body, signal) {
      const response = await ctx.connection.rpc.call('/api', 'meeting-workspace/' + endpoint, body, signal);
      if (!response.ok) throw new Error([response.error?.code, response.error?.message].filter(Boolean).join('：') || '操作失败。');
      return response.value;
    }

    const recordingFault = (meeting) => ['stale', 'failed'].includes(meeting?.recordingHealth);
    const recordingWarning = (meeting) => recordingFault(meeting)
      ? meeting.warning || '录音设备状态异常，请核对录音。' : '';

    // The shell owns recording state and mutations so opening another main panel cannot stop the poll or abort an action.
    function createRecordingStore(ctx) {
      let snapshot = { ready: false, live: null, liveDetail: null, lastId: null, busy: '', pollError: '',
        actionError: '', resultWarning: '', open: null, confirmAction: null, padOpen: false, readyBubble: null };
      let life, readController, timer;
      const processingIds = new Set();
      const listeners = new Set();
      function publish(fields) {
        snapshot = { ...snapshot, ...fields };
        for (const listener of listeners) listener();
      }
      async function poll() {
        const owner = life;
        if (!owner || owner.signal.aborted || snapshot.busy) return;
        const read = new AbortController();
        readController?.abort();
        readController = read;
        try {
          const list = await call(ctx, 'list', {}, read.signal);
          if (!Array.isArray(list)) throw new Error('会议历史返回了无效数据。');
          let readyBubble = snapshot.readyBubble;
          for (const item of list) {
            if (processing(item.status)) processingIds.add(item.id);
            else if (processingIds.has(item.id)) {
              processingIds.delete(item.id);
              if (item.status === 'ready') readyBubble = { id: item.id, title: meetingTitle(item) };
            }
          }
          let live = list.find((item) => recording(item.status) || item.status === 'starting') ?? null;
          let liveDetail = snapshot.liveDetail?.id === live?.id ? snapshot.liveDetail : null;
          let pollError = '';
          if (live && recording(live.status)) {
            try {
              const detail = await call(ctx, 'get', { id: live.id }, read.signal);
              if (recording(detail.status) || detail.status === 'starting') {
                live = { ...live, status: detail.status, recordingHealth: detail.recordingHealth,
                  warning: detail.warning, recordingElapsedMs: detail.recordingElapsedMs, receivedAt: Date.now() };
                liveDetail = detail;
              } else {
                live = null;
                liveDetail = null;
              }
            } catch (error) {
              // Do not treat a failed detail read as idle: retain the target so Stop still works.
              pollError = '无法读取录音详情：' + message(error);
              if (live.id === snapshot.live?.id) live = { ...live, recordingElapsedMs: snapshot.live.recordingElapsedMs };
            }
          }
          if (!read.signal.aborted) {
            const last = list.find((item) => item.id === snapshot.lastId);
            const resultWarning = !live && last ? last.warning || (last.status === 'failed' ? last.error : '') : '';
            publish({ ready: true, live, liveDetail, lastId: live?.id ?? snapshot.lastId,
              pollError, resultWarning, readyBubble, padOpen: live ? snapshot.padOpen : false });
          }
        } catch (error) {
          if (!read.signal.aborted) publish({ pollError: '无法读取录音状态：' + message(error) });
        } finally {
          if (readController === read && !read.signal.aborted && life === owner) timer = setTimeout(poll, 2500);
        }
      }
      async function executeAction(action) {
        const { live, ready, busy, pollError } = snapshot;
        if (!life || life.signal.aborted || busy) return;
        if (action === 'start' && (!ready || live || pollError)) return;
        if (action !== 'start' && !recording(live?.status)) return;
        if ((action === 'pause' || action === 'resume') && (pollError || recordingFault(live))) return;
        readController?.abort();
        clearTimeout(timer);
        publish({ busy: action, actionError: '', resultWarning: '', confirmAction: null });
        try {
          // Do not tie user-initiated record mutations to mount()'s AbortController so route switches never abort stop/start.
          const value = await call(ctx, 'record', action === 'start' ? { action, confirmed: true } : { action, id: live.id });
          const id = value?.id ?? live?.id;
          if (!id) throw new Error('未返回录音会议。请在历史中查看录音状态。');
          const nextLive = action === 'stop' ? null : { ...live, id,
            status: action === 'start' || action === 'resume' ? 'recording' : 'paused',
            recordingElapsedMs: action === 'start' ? 0 : live.recordingElapsedMs, receivedAt: Date.now() };
          publish({
            lastId: id,
            live: nextLive,
            liveDetail: action === 'stop' ? null : snapshot.liveDetail,
            padOpen: action === 'start' ? true : action === 'stop' ? false : snapshot.padOpen,
          });
          return id;
        } catch (error) {
          publish({ actionError: message(error) });
        } finally {
          publish({ busy: '' });
          if (life && !life.signal.aborted) void poll();
        }
      }
      return {
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        getSnapshot: () => snapshot,
        mount() {
          const owner = new AbortController();
          life = owner;
          void poll();
          return () => {
            owner.abort();
            if (life === owner) {
              readController?.abort();
              clearTimeout(timer);
              life = null;
            }
          };
        },
        requestOpen(id, tab = 'summary', pad = false) { publish({ open: { id, tab, pad } }); },
        consumeOpen(open) { if (snapshot.open === open) publish({ open: null }); },
        setPadOpen(padOpen) { publish({ padOpen: Boolean(padOpen && snapshot.live) }); },
        dismissBubble() { publish({ readyBubble: null }); },
        cancelConfirm() { publish({ confirmAction: null }); },
        confirmPending() {
          const action = snapshot.confirmAction;
          if (action) return executeAction(action);
        },
        async saveLiveNote(textValue, noteId) {
          const id = snapshot.live?.id;
          if (!id) return false;
          try {
            const updated = await call(ctx, 'note', { id, text: textValue, ...(noteId ? { noteId } : {}) });
            if (updated && Array.isArray(updated.notes)) publish({ liveDetail: updated, actionError: '' });
            return true;
          } catch (error) {
            publish({ actionError: message(error) });
            return false;
          }
        },
        act(action, options = {}) {
          if ((action === 'start' || action === 'stop') && !options.confirmed) {
            const { live, ready, busy, pollError } = snapshot;
            if (busy) return Promise.resolve();
            if (action === 'start' && (!ready || live || pollError)) return Promise.resolve();
            if (action === 'stop' && !recording(live?.status)) return Promise.resolve();
            publish({ confirmAction: action });
            return Promise.resolve();
          }
          return executeAction(action);
        },
      };
    }

    function VolMeter({ active, paused }) {
      const cls = 'mw-vol-meter' + (active && !paused ? ' is-live' : '');
      return h('span', { className: cls, 'aria-hidden': true },
        h('i'), h('i'), h('i'), h('i'), h('i'));
    }

    function RecordControls({ state, onAction, disabled }) {
      const { live, busy, ready, pollError } = state;
      const blocked = Boolean(busy || disabled);
      if (live?.status === 'starting') return null;
      if (!live) return button('开始录音', { className: 'mw-primary mw-record', disabled: blocked || !ready || Boolean(pollError),
        onClick: () => onAction('start') });
      return h('div', { className: 'mw-actions' },
        button(live.status === 'paused' ? '继续录音' : '暂停录音', { disabled: blocked || Boolean(pollError) || recordingFault(live),
          onClick: () => onAction(live.status === 'paused' ? 'resume' : 'pause') }),
        button('结束录音', { className: 'mw-danger', disabled: blocked, onClick: () => onAction('stop') }));
    }

    function RecordingOverlay({ ctx, recorder }) {
      const state = useSyncExternalStore(recorder.subscribe, recorder.getSnapshot);
      const [expanded, setExpanded] = useState(false);
      const [padPos, setPadPos] = useState(null);
      const orb = useRef(null);
      const padRef = useRef(null);
      const panelId = useId();
      useEffect(() => recorder.mount(), [recorder]);
      const { live, liveDetail, busy, ready, pollError, actionError, resultWarning, lastId, confirmAction, padOpen, readyBubble } = state;
      const warning = recordingWarning(live) || resultWarning;
      const problem = actionError || pollError || warning;
      const phase = problem ? 'error' : busy === 'start' || live?.status === 'starting' ? 'starting' : live?.status ?? 'idle';
      const status = phase === 'error' ? '录音异常' : phase === 'starting' ? '正在开始录音…' :
        STATUS[phase] ?? (ready ? '录音待命' : '正在读取录音状态…');
      const timing = live && recording(live.status) && h(Elapsed, { key: live.id, meeting: live, freeze: Boolean(pollError) });
      function openMeeting(idOverride) {
        const id = idOverride ?? live?.id ?? lastId;
        if (id) recorder.requestOpen(id, idOverride ? 'summary' : live ? 'notes' : 'summary', false);
        recorder.dismissBubble();
        ctx.layout.selectPanel(ID);
        close();
      }
      function close() { setExpanded(false); orb.current?.focus({ preventScroll: true }); }
      function startDrag(event) {
        if (event.target.closest('button')) return;
        const el = padRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const ox = event.clientX - rect.left;
        const oy = event.clientY - rect.top;
        const onMove = (ev) => {
          const left = Math.max(12, Math.min(window.innerWidth - rect.width - 12, ev.clientX - ox));
          const top = Math.max(12, Math.min(window.innerHeight - rect.height - 12, ev.clientY - oy));
          setPadPos({ left, top });
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      }
      return h('aside', { className: 'mw-float', 'data-meeting-recording-overlay': '', 'data-status': phase,
        'aria-label': '应用内录音控制', onKeyDown: (event) => {
          if (event.key === 'Escape' && confirmAction) { event.stopPropagation(); recorder.cancelConfirm(); }
          else if (event.key === 'Escape' && expanded) { event.stopPropagation(); close(); }
        } },
      h('style', null, OVERLAY_CSS),
      confirmAction && h('div', { className: 'mw-modal-mask', role: 'dialog', 'aria-modal': 'true',
        'aria-label': confirmAction === 'start' ? '确认开始录音' : '确认结束录音' },
      h('div', { className: 'mw-modal-box' },
        h('strong', null, confirmAction === 'start' ? '开始会议录音' : '结束录音'),
        h('p', null, confirmAction === 'start'
          ? '将录制麦克风和系统声音（可能包含所有可听到的应用，不仅是会议）。请先取得与会者同意，并关闭不希望录入的声音。'
          : '结束录音并开始处理此次会议？'),
        h('div', { className: 'mw-modal-actions' },
          button(confirmAction === 'start' ? '取消' : '继续录音', { onClick: () => recorder.cancelConfirm() }),
          button(confirmAction === 'start' ? '确定开始录音' : '结束录音', {
            className: confirmAction === 'start' ? 'mw-primary' : 'mw-danger',
            onClick: () => recorder.confirmPending(),
          })))),
      padOpen && live && h('section', { ref: padRef, className: 'mw-pad-float', 'aria-label': '会中速记',
        style: padPos ? { left: padPos.left + 'px', top: padPos.top + 'px', right: 'auto', bottom: 'auto' } : undefined },
      h('div', { className: 'mw-pad-head', onPointerDown: startDrag },
        h('strong', null, '会中速记'),
        h(VolMeter, { active: live.status === 'recording', paused: live.status === 'paused' }),
        timing,
        button('最小化', { onClick: () => { recorder.setPadOpen(false); setExpanded(true); } })),
      h(Notes, { key: live.id, notes: rows(liveDetail?.notes), busy: Boolean(busy),
        submit: (value, noteId) => recorder.saveLiveNote(value, noteId) }),
      h('div', { className: 'mw-pad-foot' }, h(RecordControls, { state, onAction: recorder.act }))),
      readyBubble && !expanded && !padOpen && h('div', { className: 'mw-orb-bubble', role: 'status' },
        h('span', null, '纪要已生成：' + readyBubble.title),
        button('查看纪要', { className: 'mw-primary', onClick: () => openMeeting(readyBubble.id) }),
        button('×', { 'aria-label': '关闭提醒', onClick: () => recorder.dismissBubble() })),
      h('button', { type: 'button', ref: orb, className: 'mw-orb' + (readyBubble ? ' is-ping' : ''), 'aria-expanded': expanded, 'aria-controls': panelId,
        'aria-label': status + ' · ' + (expanded ? '收起录音控制' : '展开录音控制'), title: problem || status,
        onClick: () => setExpanded((open) => !open) },
      phase === 'error' ? h('strong', { 'aria-hidden': true }, '!') : phase === 'recording'
        ? h('span', { className: 'mw-orb-wave', 'aria-hidden': true }, h('i'), h('i'), h('i'))
        : phase === 'paused' ? h('span', { className: 'mw-orb-pause', 'aria-hidden': true })
          : h(MeetingIcon, { size: 19 }),
      !expanded && timing && h('span', { 'aria-hidden': true }, timing)),
      h('section', { id: panelId, className: 'mw-orb-panel', hidden: !expanded, 'aria-label': '录音操作' },
        h('div', { className: 'mw-orb-heading' }, h('span', { className: 'mw-orb-dot', 'aria-hidden': true }),
          h('strong', { role: 'status' }, status),
          live && recording(live.status) && h(VolMeter, { active: live.status === 'recording', paused: live.status === 'paused' }),
          expanded && timing, button('收起', { onClick: close })),
        problem && h('div', { className: 'mw-orb-warning', role: 'alert' },
          [...new Set([actionError, pollError, warning].filter(Boolean))].map((notice) => h('div', { key: notice }, notice))),
        h('div', { className: 'mw-orb-actions' },
          h(RecordControls, { state, onAction: recorder.act }),
          recording(live?.status) && button(padOpen ? '收起速记' : '记手记', {
            onClick: () => { recorder.setPadOpen(!padOpen); if (!padOpen) setExpanded(false); },
          }),
          button('打开会议', { onClick: () => openMeeting() }))));
    }

    function MeetingWorkspace({ ctx, fallback, recorder }) {
      const recordingState = useSyncExternalStore(recorder.subscribe, recorder.getSnapshot);
      const uid = useId();
      const input = useRef(null);
      const active = useRef(null);
      const generation = useRef(0);
      const comparisonTrigger = useRef(null);
      const tabButtons = useRef([]);
      const [history, setHistory] = useState(null);
      const [selected, setSelected] = useState(fallback.current?.id ?? null);
      const [detail, setDetail] = useState(null);
      const [detailError, setDetailError] = useState('');
      const [tab, setTab] = useState('summary');
      const [query, setQuery] = useState('');
      const [range, setRange] = useState('all');
      const [split, setSplit] = useState(false);
      const [seek, setSeek] = useState(null);
      const [notice, setNotice] = useState('');
      const [busy, setBusy] = useState('');
      const [settingsOpen, setSettingsOpen] = useState(false);
      const [config, setConfig] = useState(null);
      const [speech, setSpeech] = useState(null);
      const [preview, setPreview] = useState(false);
      const [, refreshFallback] = useState(0);
      const current = detail?.id === selected ? detail : history?.find((item) => item.id === selected);
      const artifact = current?.artifact;
      const live = recording(recordingState.live?.status) ? recordingState.live : null;
      const detailId = live && live.id !== selected ? live.id : null;
      const [padDetail, setPadDetail] = useState(null);

      const rpc = useCallback((endpoint, body = {}, signal) => call(ctx, endpoint, body, signal), [ctx]);
      const pass = useCallback(async (id, signal) => {
        const epoch = generation.current;
        const list = await rpc('list', {}, signal);
        if (!Array.isArray(list)) throw new Error('会议历史返回了无效数据。');
        if (signal.aborted || epoch !== generation.current) return;
        list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        setHistory(list);
        if (id === null) setSelected((previous) => previous ?? list[0]?.id ?? null);
      }, [rpc]);

      useEffect(() => () => active.current?.abort(), []);
      useEffect(() => {
        const controller = new AbortController();
        let timeout;
        async function poll() {
          if (!active.current) {
            try { await pass(selected, controller.signal); }
            catch (error) { if (!controller.signal.aborted) setNotice(message(error)); }
          }
          if (!controller.signal.aborted) timeout = setTimeout(poll, 2500);
        }
        poll();
        return () => { controller.abort(); clearTimeout(timeout); };
      }, [selected, pass]);

      const listedStatus = history?.find((item) => item.id === selected)?.status;
      useEffect(() => {
        if (selected === null) return;
        const controller = new AbortController();
        let timeout;
        async function poll() {
          if (!active.current) {
            const epoch = generation.current;
            try {
              const value = await rpc('get', { id: selected }, controller.signal);
              if (!controller.signal.aborted && epoch === generation.current) { setDetail(value); setDetailError(''); }
            } catch (error) {
              if (!controller.signal.aborted && epoch === generation.current) setDetailError(message(error));
            }
          }
          if (!controller.signal.aborted) timeout = setTimeout(poll, 2500);
        }
        poll();
        return () => { controller.abort(); clearTimeout(timeout); };
      }, [rpc, selected, listedStatus]);

      useEffect(() => {
        if (!detailId) return;
        const controller = new AbortController();
        let timeout;
        async function poll() {
          if (!active.current) {
            const epoch = generation.current;
            try {
              const value = await rpc('get', { id: detailId }, controller.signal);
              if (!controller.signal.aborted && epoch === generation.current) setPadDetail(value);
            } catch { /* the recording status remains visible in meeting history */ }
          }
          if (!controller.signal.aborted) timeout = setTimeout(poll, 2500);
        }
        poll();
        return () => { controller.abort(); clearTimeout(timeout); };
      }, [rpc, detailId]);
      useEffect(() => { if (!live) recorder.setPadOpen(false); }, [live?.id, recorder]);
      useEffect(() => {
        if (!settingsOpen) return;
        const controller = new AbortController();
        rpc('settings', {}, controller.signal).then((value) => {
          if (!controller.signal.aborted) setConfig(value);
        }).catch((error) => { if (!controller.signal.aborted) setNotice(message(error)); });
        rpc('status', {}, controller.signal).then((value) => {
          if (!controller.signal.aborted) setSpeech(value);
        }).catch(() => {});
        return () => controller.abort();
      }, [rpc, settingsOpen]);

      function select(id, nextTab = 'summary') {
        if (id !== selected) { setDetail(null); setDetailError(''); }
        setSelected(id);
        setTab(nextTab);
        setSplit(false);
        setSeek(null);
        setPreview(false);
        comparisonTrigger.current = null;
      }

      useEffect(() => {
        const open = recordingState.open;
        if (!open) return;
        setSettingsOpen(false); setQuery(''); setRange('all');
        if (open.pad) recorder.setPadOpen(true);
        select(open.id, open.tab);
        recorder.consumeOpen(open);
      }, [recordingState.open, recorder]);

      async function run(kind, work) {
        if (active.current) return;
        const controller = new AbortController();
        active.current = controller;
        generation.current++;
        setBusy(kind);
        setNotice('');
        try { return await work(controller.signal); }
        catch (error) { if (!controller.signal.aborted) setNotice(message(error)); }
        finally {
          if (active.current === controller) active.current = null;
          if (!controller.signal.aborted) setBusy('');
        }
      }

      async function refresh(id, signal) {
        // Refresh the list and detail after mutations; polling resumes even if either read fails.
        const results = await Promise.allSettled([pass(id, signal), rpc('get', { id }, signal)]);
        signal.throwIfAborted();
        if (results[1].status === 'fulfilled') { setDetail(results[1].value); setDetailError(''); }
        for (const result of results) if (result.status === 'rejected') throw result.reason;
      }

      function importMeeting(event) {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file) return;
        run('import', async (signal) => {
          if (!file.size) throw new Error('文件为空。');
          // Match rc.5 browser RPC URL resolution and same-origin authentication; send the File itself.
          const response = await fetch('api/meeting-workspace/import', { method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/octet-stream', 'x-meeting-name': encodeURIComponent(file.name) },
            body: file, signal });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result?.id) throw new Error(result?.message || '导入失败（HTTP ' + response.status + '）。');
          signal.throwIfAborted();
          setQuery(''); setRange('all'); select(result.id);
          await refresh(result.id, signal);
        });
      }

      function record(action) {
        run('record', async (signal) => {
          const id = await recorder.act(action);
          if (signal.aborted || !id) return;
          if (action === 'start' || action === 'stop') {
            setQuery(''); setRange('all'); select(id, action === 'start' ? 'notes' : 'summary');
          }
          if (action === 'start' || action === 'stop' || id === selected) await refresh(id, signal);
          else await pass(selected, signal);
        });
      }

      function saveNote(id, value, noteId) {
        return run('note', async (signal) => {
          const updated = await rpc('note', { id, text: value, ...(noteId ? { noteId } : {}) }, signal);
          signal.throwIfAborted();
          const next = Array.isArray(updated?.notes) ? updated : await rpc('get', { id }, signal);
          signal.throwIfAborted();
          const set = id === selected ? setDetail : setPadDetail;
          set((previous) => ({ ...previous, ...next, id }));
          return true;
        });
      }

      function retry() {
        run('retry', async (signal) => {
          const result = await rpc('retry', { id: selected }, signal);
          signal.throwIfAborted();
          const id = result?.id ?? selected;
          if (id !== selected) select(id);
          await refresh(id, signal);
        });
      }

      function mark(itemId) {
        const approved = new Set(rows(current.approved));
        if (approved.has(itemId)) approved.delete(itemId); else approved.add(itemId);
        run('review', async (signal) => {
          const updated = await rpc('review', { id: selected, version: current.version, approved: [...approved] }, signal);
          signal.throwIfAborted();
          setDetail(updated);
          if (fallback.current?.id === selected) fallback.current = null;
          setNotice('已保存审核结果。');
        });
      }

      function handoff() {
        run('handoff', async (signal) => {
          const { prompt } = await rpc('handoff', { id: selected, version: current.version }, signal);
          signal.throwIfAborted();
          if (!text(prompt).trim()) throw new Error('未返回可继续对话的草稿。');
          const draft = { id: selected, prompt };
          fallback.current = draft;
          try {
            const { continueMeeting } = require('meeting-handoff');
            await continueMeeting(ctx, prompt);
            if (fallback.current === draft) fallback.current = null;
          } catch (error) {
            if (!signal.aborted) refreshFallback((n) => n + 1);
            throw error;
          }
        });
      }

      function copy(value, label) {
        navigator.clipboard?.writeText(value).then(() => setNotice(label), () => setNotice('无法访问剪贴板，请选中文本后手动复制。'))
          ?? setNotice('无法访问剪贴板，请选中文本后手动复制。');
      }

      function showSettings() { setNotice(''); setConfig(null); setSettingsOpen(true); }
      const closeSettings = () => { setSettingsOpen(false); setNotice(''); };
      const saveSettings = () => run('settings', async (signal) => {
        const { asrProvider, allowAudioUpload, allowTranscriptUpload, summaryProvider, summaryModel } = config.settings;
        const next = await rpc('settings', { settings: { asrProvider, allowAudioUpload, allowTranscriptUpload, summaryProvider, summaryModel } }, signal);
        signal.throwIfAborted(); setConfig(next); setNotice('已保存设置。');
      });
      const prepare = () => run('prepare', async (signal) => {
        const value = await rpc('prepare', {}, signal);
        signal.throwIfAborted(); setSpeech(value);
        setNotice(['ready', 'standby'].includes(value.phase) ? '本机转写已就绪。' : '正在准备本机转写模型，请稍后查看状态。');
      });

      useEffect(() => {
        if (!settingsOpen) return;
        const controller = new AbortController();
        let timeout;
        async function poll() {
          try {
            const value = await rpc('status', {}, controller.signal);
            if (!controller.signal.aborted) setSpeech(value);
          } catch { /* a transient status failure does not discard settings edits */ }
          if (!controller.signal.aborted) timeout = setTimeout(poll, 2500);
        }
        timeout = setTimeout(poll, 2500);
        return () => { controller.abort(); clearTimeout(timeout); };
      }, [settingsOpen, rpc]);

      const changeTab = (next) => { setTab(next); if (next === 'transcript') { setSplit(false); setSeek(null); } };
      function target(event, timestamp) {
        comparisonTrigger.current = event.currentTarget;
        if (tab !== 'transcript') setSplit(true);
        setSeek({ timestamp, seconds: secondsOf(timestamp) });
      }
      function closeSplit() {
        setSplit(false); setSeek(null);
        if (comparisonTrigger.current?.isConnected) comparisonTrigger.current.focus({ preventScroll: true });
        comparisonTrigger.current = null;
      }

      const search = query.trim().toLocaleLowerCase();
      const dated = useMemo(() => (history ?? []).filter((item) => range === 'all' || dayGroup(item.createdAt) === range), [history, range]);
      const matches = useHistorySearch(rpc, dated, search, detail);
      const canHandoff = current?.status === 'ready' && artifact && current.version != null;
      const hasSource = Boolean(current?.transcript || current?.tracks?.length);
      const playback = () => h(Playback, { key: selected, transcript: current.transcript, tracks: current.tracks, seek, onSeek: setSeek });
      const recordDetail = !live ? null : { ...(padDetail?.id === live.id ? padDetail : {}),
        ...(live.id === selected ? current : {}), ...live };
      const renderRecordControls = () => h(RecordControls, { state: recordingState, onAction: record, disabled: Boolean(busy) });
      const recordProblem = recordingState.actionError || recordingState.pollError || recordingWarning(live);
      const minutes = () => h(Minutes, { artifact, version: current.version, approved: rows(current.approved), locked: !!busy || !canHandoff, mark,
        evidence: (event, stamp, source) => source === 'user_note' ? changeTab('notes') : target(event, stamp) });

      return h('div', { className: 'mw-root', 'data-meeting-workspace': '' }, h('style', null, CSS),
        settingsOpen ? h(Settings, { config, setConfig, close: closeSettings, save: saveSettings, prepare, speech, busy, notice }) :
          h('div', { className: 'mw-shell' },
            h('aside', { className: 'mw-rail', 'aria-label': '会议历史' },
              h('div', { className: 'mw-rail-head' },
                h('div', { className: 'mw-row' }, h('h2', null, TITLE), h('div', { className: 'mw-actions' },
                  button('+ 导入', { disabled: !!busy, onClick: () => input.current?.click() }),
                  button('设置', { disabled: !!busy, title: '会议助手设置', onClick: showSettings }))),
                h('input', { type: 'file', name: 'meetingImport', hidden: true, accept: '.wav,.mp3,.m4a,.mp4,.webm,.txt,.md', ref: input, onChange: importMeeting }),
                live ? h('div', { className: 'mw-recording', 'data-status': recordingFault(live) ? 'error' : live.status },
                  h('div', { className: 'mw-row' }, button(recordingFault(live) ? '录音异常' : STATUS[live.status],
                    { onClick: () => select(live.id, 'notes'), disabled: !!busy }),
                    h(Elapsed, { meeting: recordDetail, freeze: Boolean(recordingState.pollError) }),
                    button(recordingState.padOpen ? '收起速记' : '记手记', { onClick: () => recorder.setPadOpen(!recordingState.padOpen) })), renderRecordControls())
                  : recordingState.busy === 'start' || recordingState.live?.status === 'starting'
                    ? h('small', { role: 'status' }, '正在开始录音…') : renderRecordControls(),
                recordProblem && h('small', { className: 'mw-error', role: 'status' }, recordProblem),
                h('input', { type: 'search', className: 'mw-search', placeholder: '搜索标题、纪要或原文…', 'aria-label': '搜索会议',
                  value: query, onChange: (event) => setQuery(event.currentTarget.value) }),
                h('div', { className: 'mw-dates', 'aria-label': '按日期筛选' }, DATES.map(([id, label]) => button(label, {
                  key: id, 'aria-pressed': range === id, onClick: () => setRange(id),
                })))),
              h('ul', { className: 'mw-history' }, matches.items.length ? matches.items.map((item) => h('li', { key: item.id },
                button(h('span', null, h('strong', null, meetingTitle(item)), h('small', null, dateLabel(item.createdAt), ' · ', STATUS[item.status] ?? item.status)), {
                  className: 'mw-meeting', 'data-meeting-id': item.id, 'aria-current': item.id === selected ? 'true' : undefined,
                  disabled: !!busy, onClick: () => { setNotice(''); select(item.id); },
                }))) : h('li', { className: 'mw-muted', role: 'status' }, !history ? '正在读取会议历史…' : matches.pending ? '正在搜索纪要和原文…'
                : history.length ? '没有匹配的会议' : '暂无会议'))),
            h('div', { className: 'mw-detail-wrap' },
              h('section', { className: 'mw-stage', 'aria-label': '会议详情' },
                h('header', { className: 'mw-header' },
                  h('div', { className: 'mw-header-row' }, h('div', null,
                    h('h1', null, current ? meetingTitle(current) : TITLE),
                    current && h('div', { className: 'mw-muted' }, [dateLabel(current.createdAt), STATUS[current.status],
                      artifact?.template_name || SCENES[artifact?.scene_type]].filter(Boolean).join(' · '))),
                    current && h('div', { className: 'mw-actions' },
                      artifact && button('复制纪要', { onClick: () => copy(cleanMinutes(artifact), '已复制纪要。') }),
                      button('继续对话', { className: 'mw-accent', disabled: !!busy || !canHandoff,
                        title: '将已审材料放入普通对话草稿，不会自动发送；发送时使用普通对话所选模型', onClick: handoff }),
                      (artifact || hasSource) && h('details', { className: 'mw-more' }, h('summary', { 'aria-label': '更多操作' }, '···'),
                        h('div', null, artifact && button('预览纪要输出', { onClick: () => setPreview((open) => !open) }),
                          artifact && button('重新生成纪要', { disabled: !!busy || !canHandoff, onClick: retry }),
                          current.transcript && button('导出转写原文 (.txt)', { onClick: () => download(current.transcript, meetingTitle(current)) }))))),
                  current && h('div', { className: 'mw-header-row mw-tabrow' },
                    h('div', { role: 'tablist', 'aria-label': '会议内容', className: 'mw-tabs' }, TABS.map(([id, label], index) => button(label, {
                      key: id, id: uid + '-' + id, role: 'tab', 'aria-selected': tab === id, 'aria-controls': uid + '-body',
                      tabIndex: tab === id ? 0 : -1, ref: (node) => { tabButtons.current[index] = node; }, onClick: () => changeTab(id),
                      onKeyDown: (event) => {
                        const next = ({ ArrowRight: (index + 1) % TABS.length, ArrowLeft: (index + TABS.length - 1) % TABS.length,
                          Home: 0, End: TABS.length - 1 })[event.key];
                        if (next !== undefined) { event.preventDefault(); changeTab(TABS[next][0]); tabButtons.current[next]?.focus(); }
                      },
                    }))),
                    tab !== 'transcript' && button('分栏对照', { disabled: !hasSource, 'aria-expanded': split, onClick: (event) => {
                      if (split) closeSplit(); else { comparisonTrigger.current = event.currentTarget; setSeek(null); setSplit(true); }
                    } }))),
                notice && h('div', { className: 'mw-notice', role: 'status' }, notice),
                h('div', { className: 'mw-scroll' }, h('div', { className: 'mw-reading', id: uid + '-body', role: current ? 'tabpanel' : undefined,
                  'aria-labelledby': current ? uid + '-' + tab : undefined },
                  !current ? h('div', { className: 'mw-card mw-empty' }, h('strong', null, '整理一次会议'),
                    h('div', { className: 'mw-muted' }, '开始录音，或导入录音 / 转写文件。'),
                    h('div', { className: 'mw-actions', style: { justifyContent: 'center', marginTop: '8px' } },
                      !live && button('开始录音', { className: 'mw-primary', disabled: !!busy || !recordingState.ready || Boolean(recordingState.pollError), onClick: () => record('start') }),
                      button('导入文件', { disabled: !!busy, onClick: () => input.current?.click() }))) : null,
                  detailError && h('div', { className: 'mw-card mw-error', role: 'alert' }, detailError),
                  current?.warning && h('div', { className: 'mw-card mw-error', role: 'status' }, current.warning),
                  current?.status === 'failed' && h('div', { className: 'mw-card mw-error', role: 'alert' }, h('strong', null, '处理失败'),
                    current.error && h('p', null, typeof current.error === 'string' ? current.error : message(current.error)),
                    h('div', { className: 'mw-actions' }, button('重试处理', { onClick: retry, disabled: !!busy }), button('检查设置', { onClick: showSettings, disabled: !!busy }))),
                  busy === 'import' && h('p', { role: 'status' }, '正在导入会议…'),
                  current && processing(current.status) && h('div', { className: 'mw-card mw-empty', role: 'status' },
                    h('strong', null, STATUS[current.status] + '…'), h('span', { className: 'mw-muted' }, '你可以先查看会中手记或其他会议。')),
                  current && tab === 'summary' && (artifact ? minutes() : !processing(current.status) && current.status !== 'failed' &&
                    h('p', { className: 'mw-muted' }, detail?.id === selected ? '暂无会议纪要。' : '正在读取会议详情…')),
                  current && tab === 'notes' && h(Notes, { key: selected, notes: rows(current.notes), submit: (value, noteId) => saveNote(selected, value, noteId),
                    busy: !!busy || detail?.id !== selected, jump: hasSource ? target : null,
                    onSync: current?.transcript && !processing(current?.status) ? retry : null }),
                  current && tab === 'transcript' && playback(),
                  preview && artifact && h('div', { className: 'mw-card' }, h('div', { className: 'mw-row' }, h('strong', null, '纪要输出预览'),
                    button('关闭预览', { onClick: () => setPreview(false) })), h('pre', { className: 'mw-text' }, cleanMinutes(artifact))),
                  fallback.current?.id === selected && h('div', { className: 'mw-card' }, h('p', null, '对话草稿未确认写入。你可以手动复制后粘贴到对话中。'),
                    button('复制对话草稿', { onClick: () => copy(fallback.current.prompt, '已复制对话草稿。') }),
                    h('textarea', { readOnly: true, rows: 4, 'aria-label': '对话草稿', value: fallback.current.prompt }))))),
              split && current && h('aside', { className: 'mw-split', 'aria-label': '分栏对照' },
                h('div', { className: 'mw-split-head mw-row' }, h('strong', null, '转写原文与原声'), button('关闭', { onClick: closeSplit, 'aria-label': '关闭分栏对照' })),
                h('div', { className: 'mw-scroll mw-split-body' }, playback())))));
    }

    function meetingTitle(item) { return item.artifact?.title || item.title || item.filename || '未命名会议'; }
    function dateLabel(value) {
      if (value == null) return '';
      const date = new Date(value);
      return Number.isNaN(+date) ? '' : date.toLocaleString('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      });
    }
    function dayGroup(value) {
      if (value == null) return 'earlier';
      const date = new Date(value), today = new Date(), yesterday = new Date(today);
      yesterday.setDate(today.getDate() - 1);
      const day = date.toDateString();
      return day === today.toDateString() ? 'today' : day === yesterday.toDateString() ? 'yesterday' : 'earlier';
    }
    function useHistorySearch(rpc, meetings, query, detail) {
      // List is metadata-only. Fetch details on demand, in small batches, and
      // cache immutable revisions for the current lifetime of this panel.
      const cache = useRef(new Map());
      const [results, setResults] = useState(null);
      const idMatches = (item) => [item.title, item.filename].some((value) => text(value).toLocaleLowerCase().includes(query));
      const key = JSON.stringify(meetings.map((item) => [item.id, item.status, item.title, item.filename]));
      const snapshot = useMemo(() => JSON.parse(key), [key]);
      const detailSearch = useMemo(() => detail && [detail.id, detail.status, searchableDetail(detail)], [detail]);
      const selectedId = detailSearch?.[0], selectedStatus = detailSearch?.[1], selectedText = detailSearch?.[2];
      useEffect(() => {
        if (!query) return;
        const controller = new AbortController();
        const { signal } = controller;
        const ids = new Set();
        async function search() {
          for (let start = 0; start < snapshot.length && !signal.aborted; start += 4) {
            await Promise.all(snapshot.slice(start, start + 4).map(async ([id, status, title, filename]) => {
              if ([title, filename].some((value) => text(value).toLocaleLowerCase().includes(query))) return;
              try {
                const cacheKey = JSON.stringify([id, status]);
                let body = id === selectedId && status === selectedStatus ? selectedText : cache.current.get(cacheKey);
                if (body === undefined) {
                  const data = await rpc('get', { id }, signal);
                  if (signal.aborted) return;
                  body = searchableDetail(data);
                  if (data?.status === 'ready' && cache.current.size < 100) cache.current.set(cacheKey, body);
                }
                if (body.includes(query)) ids.add(id);
              } catch { /* one missing item should not hide other results */ }
            }));
          }
          if (!signal.aborted) setResults({ snapshot, query, ids });
        }
        const timer = setTimeout(search, 250);
        return () => { clearTimeout(timer); controller.abort(); };
      }, [query, snapshot, rpc, selectedId, selectedStatus, selectedText]);
      if (!query) return { items: meetings, pending: false };
      const fresh = results?.snapshot === snapshot && results.query === query;
      return { items: meetings.filter((item) => idMatches(item) || (fresh && results.ids.has(item.id))), pending: !fresh };
    }
    function searchableDetail(value) {
      return [text(value?.artifact?.title), text(value?.transcript), value?.artifact ? cleanMinutes(value.artifact) : ''].join('\n').toLocaleLowerCase();
    }
    function secondsOf(stamp) {
      if (!/^(?:\d+:){1,2}[0-5]\d$/.test(stamp)) return null;
      return stamp.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    }
    function clock(value) {
      const total = Math.max(0, Math.floor(Number(value) || 0));
      return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
    }
    function Elapsed({ meeting, freeze = false }) {
      const base = meeting?.recordingElapsedMs;
      const receivedAt = meeting?.receivedAt;
      const ticking = Number.isFinite(base) && meeting?.status === 'recording' && !freeze && !recordingFault(meeting);
      const [, tick] = useState(0);
      useEffect(() => {
        if (!ticking) return;
        const timer = setInterval(() => tick((n) => n + 1), 250);
        return () => clearInterval(timer);
      }, [ticking]);
      const ms = base + (ticking && receivedAt != null ? Math.max(0, Date.now() - receivedAt) : 0);
      return h('span', { className: 'mw-clock' }, Number.isFinite(base) ? clock(ms / 1000) : '—:—');
    }

    function Minutes({ artifact, version, approved, locked, mark, evidence }) {
      const sections = [
        ['摘要', rows(artifact.executive_summary), null], ['决策', rows(artifact.decisions), 'd'],
        ['行动项', rows(artifact.action_items), 'a'], ['未决问题', rows(artifact.open_questions), null],
      ];
      return h('div', { className: 'mw-minutes' },
        h('div', { className: 'mw-review-bar' },
          h('span', null, '已审核 ' + approved.length + ' / ' + (sections[1][1].length + sections[2][1].length) + (version != null ? ' · 版本 ' + version : '')),
          h('span', { className: 'mw-muted' }, '勾选后点「继续对话」仅带入已确认事实')),
        sections.map(([name, items, prefix]) => h('section', { key: name }, h('h2', null, name),
          items.length ? h('ul', null, items.map((item, idx) => {
            if (typeof item === 'string') return h('li', { key: idx }, item);
            const id = prefix && prefix + ':' + idx;
            const stamp = item.evidence_timestamp;
            const start = text(stamp).split(/\s*[-–—]\s*/)[0];
            const statement = item.statement || item.task || item.question;
            return h('li', { key: idx },
              id ? h('label', { className: 'mw-review-label' }, h('input', { type: 'checkbox', checked: approved.includes(id),
                disabled: locked, onChange: () => mark(id), 'aria-label': '审核：' + statement }), h('span', null, statement)) : statement,
              item.context && h('div', { className: 'mw-muted' }, item.context),
              (item.task || stamp) && h('div', { className: 'mw-item-meta' },
                item.task && h('span', { className: 'mw-muted' }, (item.owner || '待确认') + ' · ' + (item.due_date || '待确认')),
                stamp && (secondsOf(start) !== null || item.evidence_source === 'user_note'
                  ? button(stamp, { className: 'mw-stamp', title: '查看证据', onClick: (event) => evidence(event, start, item.evidence_source) })
                  : h('span', { className: 'mw-muted' }, stamp))));
          })) : h('p', { className: 'mw-muted' }, prefix === 'd' && artifact.explicit_empty_reason || '暂无'))));
    }
    function Notes({ notes, submit, busy, jump, onSync }) {
      const [draft, setDraft] = useState('');
      const [editId, setEditId] = useState(null);
      const [editText, setEditText] = useState('');
      function addNote(event) {
        event.preventDefault();
        if (busy || !draft.trim()) return;
        Promise.resolve(submit(draft.trim())).then((saved) => { if (saved) setDraft(''); }, () => {});
      }
      function saveInline(noteId) {
        if (busy || !editText.trim()) return;
        Promise.resolve(submit(editText.trim(), noteId)).then((saved) => { if (saved) { setEditId(null); setEditText(''); } }, () => {});
      }
      return h('div', { className: 'mw-notes mw-card' },
        onSync && notes.length > 0 && h('div', { className: 'mw-notes-bar' },
          h('span', { className: 'mw-muted' }, '手记与转写原文隔离保存，可随时融合进纪要'),
          button('根据最新手记更新纪要', { className: 'mw-accent', disabled: busy, onClick: onSync })),
        notes.length ? h('ul', null, notes.map((note) => {
          const tsLabel = note.ts || (typeof note.atMs === 'number' ? clock(note.atMs / 1000) : '—:—');
          const isEditing = editId === note.id;
          return h('li', { key: note.id },
            jump && typeof note.atMs === 'number' ? button(tsLabel, { className: 'mw-stamp', title: '定位手记时间', onClick: (event) => jump(event, clock(note.atMs / 1000)) })
              : h('span', { className: 'mw-clock mw-muted' }, tsLabel),
            isEditing ? h('div', { className: 'mw-note-inline' },
              h('textarea', { value: editText, rows: 2, autoFocus: true, readOnly: busy, 'aria-label': '编辑手记内容',
                onChange: (event) => setEditText(event.currentTarget.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) saveInline(note.id);
                  if (event.key === 'Escape') { setEditId(null); setEditText(''); }
                } }),
              h('div', { className: 'mw-actions' },
                button('取消', { disabled: busy, onClick: () => { setEditId(null); setEditText(''); } }),
                button('保存', { className: 'mw-accent', disabled: busy || !editText.trim(), onClick: () => saveInline(note.id) })))
              : h('span', { className: 'mw-note-text', title: '点击编辑', onClick: () => { if (!busy) { setEditId(note.id); setEditText(note.text); } } }, note.text),
            !isEditing && button('×', { className: 'mw-note-del', disabled: busy, 'aria-label': '删除手记', title: '删除手记',
              onClick: () => Promise.resolve(submit('', note.id)).catch(() => {}) }));
        }))
          : h('p', { className: 'mw-muted' }, '暂无会中手记。'),
        h('form', { className: 'mw-note-form', onSubmit: addNote },
          h('textarea', { value: draft, readOnly: busy, rows: 2, placeholder: '记录关键想法、决策和待办…', 'aria-label': '手记内容',
            onChange: (event) => setDraft(event.currentTarget.value), onKeyDown: (event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) addNote(event);
            } }),
          h('div', { className: 'mw-actions' },
            h('button', { type: 'submit', className: 'mw-accent', disabled: busy || !draft.trim() }, '添加手记'))));
    }

    function Playback({ transcript, tracks, seek, onSeek }) {
      const audio = useRef(null), anchor = useRef(null), offset = useRef(0);
      const [activeTrack, setTrack] = useState(null);
      const [search, setSearch] = useState('');
      const [error, setError] = useState('');
      const available = rows(tracks).filter((track) => text(track.url));
      const track = available.find(({ id }) => id === activeTrack) ?? available[0];
      // The host returns logical API URLs. Resolve those below the browser mount,
      // using the same cookie context as the app; never request arbitrary origins.
      const url = track && mediaUrl(track.url);
      const lines = useMemo(() => text(transcript).split(/\r?\n/).map((line, index) => {
        const match = line.match(STAMP);
        const stamp = match?.[1] ?? match?.[2];
        return { line, index, stamp, seconds: stamp ? secondsOf(stamp) : null };
      }), [transcript]);
      const matched = useMemo(() => seek && (lines.find((line) => line.seconds != null && line.seconds === seek.seconds)
        ?? lines.reduce((best, line) => line.seconds != null && line.seconds <= seek.seconds && (!best || line.seconds > best.seconds) ? line : best, null)), [lines, seek]);
      useEffect(() => { setSearch(''); }, [seek]);
      useEffect(() => { anchor.current?.scrollIntoView({ block: 'nearest' }); }, [matched, search]);
      function position(seconds) {
        const player = audio.current;
        if (!player || !Number.isFinite(seconds)) return;
        offset.current = seconds;
        if (player.readyState > 0) player.currentTime = Math.min(seconds, Number.isFinite(player.duration) ? player.duration : seconds);
      }
      useEffect(() => { if (seek?.seconds != null) position(seek.seconds); }, [seek]);
      useEffect(() => { setError(''); }, [url]);
      return h('div', { className: 'mw-playback' },
        url ? h('div', { className: 'mw-player' }, h('div', { className: 'mw-row' }, h('strong', null, '原声回放'),
          available.length > 1 ? h('label', null, '音轨 ', h('select', { value: track.id, 'aria-label': '播放音轨', onChange: (event) => {
            if (audio.current?.readyState > 0) offset.current = audio.current.currentTime;
            setTrack(event.currentTarget.value);
          } }, available.map((item) => h('option', { key: item.id, value: item.id }, item.label || item.id)))) : h('span', { className: 'mw-muted' }, track.label)),
          h('audio', { key: url, controls: true, preload: 'metadata', ref: audio, src: url, 'aria-label': '播放原声',
            onLoadedMetadata: () => position(offset.current), onError: () => setError('无法播放此音轨。') }),
          error && h('span', { role: 'status' }, error)) : h('p', { className: 'mw-muted' }, '没有可播放的原声。'),
        transcript ? h('div', null,
          h('input', { type: 'search', className: 'mw-search', placeholder: '在转写原文中检索…', 'aria-label': '检索转写原文', value: search,
            onChange: (event) => setSearch(event.currentTarget.value) }),
          h('div', { className: 'mw-transcript', 'aria-label': '只读转写原文' }, lines.filter(({ line }) => !search || line.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
            .map(({ line, index, stamp, seconds }) => h('div', { key: index, ref: matched?.index === index ? anchor : undefined,
              className: matched?.index === index ? 'mw-highlight' : undefined },
              stamp ? h('span', null, button(stamp, { className: 'mw-stamp', onClick: () => onSeek({ timestamp: stamp, seconds }), title: '定位到 ' + stamp }), ' ', line.replace(STAMP, '').trimStart()) : line || '\u00a0'))))
          : h('p', { className: 'mw-muted' }, '暂无转写原文。'));
    }

    function mediaUrl(value) {
      try {
        const logical = value.startsWith('/api/meeting-workspace/') ? value.slice(1) : value;
        const url = new URL(logical, document.baseURI);
        return url.origin === window.location.origin && /^https?:$/.test(url.protocol) ? url.href : null;
      } catch { return null; }
    }

    function Settings({ config, setConfig, close, save, prepare, speech, busy, notice }) {
      const [stab, setStab] = useState('asr');
      const settings = config?.settings;
      const options = rows(config?.models);
      const modelIndex = settings ? options.findIndex((entry) => entry.provider === settings.summaryProvider && entry.model === settings.summaryModel) : -1;
      const update = (fields) => setConfig((previous) => ({ ...previous, settings: { ...previous.settings, ...fields } }));
      const consent = (name, label) => h('label', { className: 'mw-consent' },
        h('input', { type: 'checkbox', name, checked: settings[name] === true, disabled: !!busy,
          onChange: (event) => update({ [name]: event.currentTarget.checked }) }), label);
      const navItems = [['asr', '转写与模型'], ['glossary', '术语与人名'], ['templates', '纪要模板'], ['teams', 'Teams 提醒']];
      return h('div', { className: 'mw-shell' }, h('aside', { className: 'mw-rail mw-settings-nav' },
        button('← 返回会议助手', { 'aria-label': '返回会议助手', onClick: close, disabled: !!busy }),
        h('h2', null, '会议助手设置'),
        navItems.map(([id, label]) => button(label, { key: id, className: 'mw-settings-tab',
          'aria-current': stab === id ? 'page' : undefined, onClick: () => setStab(id) }))),
        h('section', { className: 'mw-stage mw-scroll mw-settings', 'aria-label': '会议助手设置' }, h('div', { className: 'mw-settings-inner' },
          h('header', { className: 'mw-header-row' }, h('div', null, h('h1', null, navItems.find(([id]) => id === stab)?.[1] ?? '转写与模型'),
            h('p', { className: 'mw-muted' }, '配置语音转写引擎与会后固定总结模型。原始音频与原文保留为只读。')),
            stab === 'asr' && button('保存设置', { className: 'mw-accent', onClick: save, disabled: !settings || !!busy })),
          notice && h('p', { role: 'status' }, notice),
          stab === 'asr' && (settings ? h('div', { className: 'mw-settings-cards' },
            h('section', { className: 'mw-card' }, h('h2', null, '语音转写引擎（ASR）'),
              h('label', null, '转写引擎', h('select', { name: 'asrProvider', value: settings.asrProvider ?? '', disabled: !!busy,
                onChange: (event) => update({ asrProvider: event.currentTarget.value }) },
                !rows(config.asrProviders).some(({ id }) => id === settings.asrProvider) && h('option', { value: settings.asrProvider ?? '' }, settings.asrProvider || '未配置'),
                rows(config.asrProviders).map((entry) => h('option', { key: entry.id, value: entry.id }, entry.label || entry.id)))),
              consent('allowAudioUpload', '允许向外部转写服务上传原始音频'),
              h('div', { className: 'mw-actions mw-asr' }, button('准备本机转写模型', { onClick: prepare, disabled: !!busy }),
                speech?.phase && h('span', { className: 'mw-muted' }, '本机转写状态：' + ({ ready: '就绪', standby: '就绪', preparing: '正在准备', unavailable: '不可用' }[speech.phase] ?? speech.phase)))),
            h('section', { className: 'mw-card' }, h('h2', null, '会后自动总结模型'),
              h('p', { className: 'mw-muted' }, '从 DSH 已配置的模型中指定。继续对话不会自动发送；在普通对话中点击发送时，内容由该会话所选模型处理。'),
              h('label', null, '会后默认总结模型', h('select', { name: 'summaryModel', value: String(modelIndex), disabled: !!busy,
                onChange: (event) => {
                  const model = options[Number(event.currentTarget.value)];
                  update({ summaryProvider: model?.provider ?? '', summaryModel: model?.model ?? '' });
                } }, h('option', { value: '-1' }, settings.summaryModel ? settings.summaryModel + '（不可用）' : '请选择总结模型'),
                options.map((entry, index) => h('option', { key: entry.provider + '/' + entry.model, value: String(index) }, entry.label || entry.model)))),
              consent('allowTranscriptUpload', '允许向总结模型上传转写原文')))
            : !notice && h('p', { className: 'mw-muted', role: 'status' }, '正在读取设置…')),
          stab === 'glossary' && h('div', { className: 'mw-card' }, h('h2', null, '术语表与说话人映射'),
            h('p', { className: 'mw-muted' }, '项目术语规范词由 contracts/glossary.txt 统一托管（只读防漂移）；匿名说话人可通过人工核验映射。')),
          stab === 'templates' && h('div', { className: 'mw-card' }, h('h2', null, '纪要场景与模板'),
            h('p', { className: 'mw-muted' }, '内置 5 类会议场景（通用纪要 / 需求评审 / 客户访谈 / 项目同步 / 技术方案），均受 R-FACT-01~05 约束。')),
          stab === 'teams' && h('div', { className: 'mw-card' }, h('h2', null, 'Teams 会议自动提醒'),
            h('p', { className: 'mw-muted' }, 'Windows 桌面端原生进程监听已预留；当前版本通过左栏与右下角浮球显式确认开录。')))));
    }

    function cleanMinutes(artifact) {
      const sections = [
        ['摘要', rows(artifact.executive_summary)], ['决策', rows(artifact.decisions).map((item) => item.statement)],
        ['行动项', rows(artifact.action_items).map((item) => item.task + '（负责人：' + (item.owner || '待确认') + '；截止：' + (item.due_date || '待确认') + '）')],
        ['未决问题', rows(artifact.open_questions).map((item) => item.context ? item.question + ' — ' + item.context : item.question)],
      ];
      return [artifact.title, ...sections.filter(([, values]) => values.length).map(([name, values]) =>
        name + '\n' + values.map((value) => '• ' + value).join('\n'))].filter(Boolean).join('\n\n');
    }
    function download(content, title) {
      const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a');
      const filename = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100) || 'meeting';
      link.href = url;
      link.download = filename + '-转写原文.txt';
      document.body.appendChild(link);
      try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
    }

    // Root overlay is in-app only with fixed viewport positioning so route switches never clip controls.
    const OVERLAY_CSS = String.raw`
      aside.mw-float{position:fixed;right:max(20px,env(safe-area-inset-right));bottom:max(20px,env(safe-area-inset-bottom));z-index:80;
        display:grid;justify-items:end;gap:8px;max-width:calc(100vw - 40px);pointer-events:none;
        color:#14171f;color-scheme:light;font:13px/1.5 system-ui,"Microsoft YaHei UI",sans-serif;
        --mw-orb-color:#5d6779;--mw-orb-border:#cdd6ff;--mw-orb-tint:#fff}
      .mw-float *{box-sizing:border-box}.mw-float .mw-orb,.mw-float .mw-orb-panel,.mw-float .mw-pad-float,.mw-float .mw-orb-bubble,.mw-float .mw-modal-mask{pointer-events:auto}
      .mw-float button{font:inherit;color:inherit;cursor:pointer}.mw-float button:disabled{opacity:.6;cursor:not-allowed}
      .mw-float button:focus-visible{outline:2px solid #4d6bfe;outline-offset:2px}
      .mw-float[data-status=recording]{--mw-orb-color:#be123c;--mw-orb-border:#f3a6b8}
      .mw-float[data-status=paused]{--mw-orb-color:#984c11;--mw-orb-border:#f3cf84;--mw-orb-tint:#fffbeb}
      .mw-float[data-status=error]{--mw-orb-color:#94203a;--mw-orb-border:#eba1af;--mw-orb-tint:#fff1f2}
      .mw-float .mw-orb{grid-row:3;border-radius:50%;width:50px;height:50px;border:1px solid var(--mw-orb-border);
        background:var(--mw-orb-tint);box-shadow:0 8px 25px #14171f24;color:var(--mw-orb-color);position:relative;
        display:grid;align-content:center;justify-items:center;gap:2px;padding:0;line-height:1}
      .mw-orb:hover{border-color:#4d6bfe}.mw-orb.is-ping{box-shadow:0 0 0 4px #4d6bfe33,0 8px 25px #14171f24}
      .mw-orb .mw-clock{font-size:10px;font-weight:700}
      .mw-orb strong{font-size:19px}.mw-orb-pause{width:10px;height:12px;border-inline:3px solid currentColor}
      .mw-orb-wave{display:flex;align-items:center;gap:2px;height:13px}.mw-orb-wave i{width:3px;height:8px;border-radius:2px;
        background:currentColor;animation:mw-wave .9s ease-in-out infinite alternate}.mw-orb-wave i:nth-child(2){height:13px;animation-delay:.18s}
      .mw-orb-wave i:nth-child(3){animation-delay:.34s}
      .mw-vol-meter{display:inline-flex;align-items:center;gap:2px;height:14px;padding:0 2px}
      .mw-vol-meter i{width:2.5px;height:4px;border-radius:2px;background:currentColor;opacity:.45}
      .mw-vol-meter.is-live i{opacity:1;animation:mw-wave .75s ease-in-out infinite alternate}
      .mw-vol-meter.is-live i:nth-child(2){height:10px;animation-delay:.12s}
      .mw-vol-meter.is-live i:nth-child(3){height:14px;animation-delay:.24s}
      .mw-vol-meter.is-live i:nth-child(4){height:9px;animation-delay:.36s}
      .mw-vol-meter.is-live i:nth-child(5){height:6px;animation-delay:.48s}
      @keyframes mw-wave{from{transform:scaleY(.5)}to{transform:scaleY(1)}}
      @media(prefers-reduced-motion:reduce){.mw-orb-wave i,.mw-vol-meter.is-live i{animation:none}}
      .mw-orb-bubble{grid-row:1;display:flex;align-items:center;gap:8px;padding:7px 11px;border-radius:14px;
        border:1px solid #dce4ff;background:#fff;box-shadow:0 8px 24px #14171f22}
      .mw-orb-bubble button{border-radius:999px;border:1px solid #e0e5ef;background:#fff;padding:2px 9px}
      .mw-orb-bubble .mw-primary{background:#14171f;color:#fff;border-color:#14171f}
      .mw-orb-panel{grid-row:2;width:max-content;max-width:100%;max-height:calc(100dvh - 90px);overflow:auto;overflow-wrap:anywhere;
        border:1px solid #e0e5ef;border-radius:20px;background:#fff;box-shadow:0 10px 34px #14171f29;padding:9px 12px}
      .mw-orb-panel[hidden]{display:none}.mw-orb-heading,.mw-orb-actions,.mw-orb-actions .mw-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .mw-orb-heading{color:var(--mw-orb-color);margin-bottom:7px}.mw-orb-heading button{margin-inline-start:auto}
      .mw-orb-dot{width:8px;height:8px;border-radius:50%;background:currentColor}
      .mw-orb-panel button,.mw-pad-float button,.mw-modal-box button{border-radius:8px;border:1px solid #e0e5ef;background:#fff;color:#14171f;padding:4px 10px;white-space:nowrap}
      .mw-orb-panel button{border-radius:999px}
      .mw-orb-panel button:not(:disabled):hover,.mw-pad-float button:not(:disabled):hover,.mw-modal-box button:not(:disabled):hover{background:#f1f4fb}
      .mw-float .mw-primary{background:#14171f;color:#fff;border-color:#14171f}
      .mw-float .mw-primary:not(:disabled):hover{background:#303645}
      .mw-float .mw-danger{color:#a41533;border-color:#ffc8d2}
      .mw-orb-warning{max-width:245px;margin-bottom:7px;padding:5px 8px;color:#94203a;background:#fff1f2;border-radius:8px}
      .mw-float .mw-clock{font-variant-numeric:tabular-nums}
      .mw-pad-float{position:fixed;right:20px;bottom:82px;width:360px;min-width:280px;min-height:220px;max-width:calc(100vw - 40px);max-height:calc(100dvh - 110px);
        resize:both;overflow:auto;border:1px solid #d7dde8;border-radius:14px;background:#fff;box-shadow:0 14px 38px #14171f2c;padding:10px;display:grid;gap:8px}
      .mw-pad-head{display:flex;align-items:center;gap:8px;cursor:grab;user-select:none;padding-bottom:6px;border-bottom:1px solid #eef1f6}
      .mw-pad-head button{margin-inline-start:auto}
      .mw-pad-foot{display:flex;justify-content:flex-end;padding-top:4px;border-top:1px solid #eef1f6}
      .mw-pad-float .mw-notes{border:0;background:transparent;margin:0}.mw-pad-float .mw-notes ul{list-style:none;margin:0;padding:0;max-height:210px;overflow:auto}
      .mw-pad-float .mw-notes li{display:flex;align-items:baseline;gap:8px;padding:5px 0;border-bottom:1px solid #eef1f6}
      .mw-pad-float .mw-note-text{flex:1;min-width:0;cursor:pointer;white-space:pre-wrap}
      .mw-pad-float .mw-note-form{display:grid;gap:6px;padding-top:6px}.mw-pad-float textarea{width:100%;border:1px solid #e0e5ef;border-radius:8px;padding:6px 8px;font:inherit}
      .mw-modal-mask{position:fixed;inset:0;z-index:90;background:#14171f40;display:grid;place-items:center;padding:16px}
      .mw-modal-box{width:min(400px,100%);background:#fff;border:1px solid #e0e5ef;border-radius:14px;padding:16px 18px;box-shadow:0 16px 40px #14171f33;display:grid;gap:10px}
      .mw-modal-box p{margin:0;color:#5d6779}.mw-modal-actions{display:flex;justify-content:flex-end;gap:8px}
    `;

    // Scope the prototype's light palette and size rules to the global main panel.
    const CSS = String.raw`
      .mw-root{--border:#e8ecf2;--ink:#14171f;--muted:#5d6779;--accent:#4d6bfe;--rail:#fafbfd;--soft:#f4f6fa;
        color-scheme:light;color:var(--ink);background:#fff;font:14px/1.55 system-ui,"Microsoft YaHei UI",sans-serif;
        width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;position:relative;container:meeting-main/inline-size;overflow-wrap:anywhere}
      .mw-root *{box-sizing:border-box}.mw-root h1,.mw-root h2,.mw-root strong{color:var(--ink)}
      .mw-root h1{font-size:21px;line-height:1.3;margin:0 0 6px}.mw-root h2{font-size:15px;margin:0 0 6px}
      .mw-root button,.mw-root textarea,.mw-root input,.mw-root select{font:inherit;color:inherit}.mw-root button,.mw-root summary{cursor:pointer}
      .mw-root button{background:#fff;border:1px solid var(--border);border-radius:8px;padding:4px 9px;font-size:12px}
      .mw-root button:not(:disabled):hover{background:var(--soft)}.mw-root button:disabled{opacity:.53;cursor:not-allowed}
      .mw-root :focus-visible{outline:2px solid var(--accent);outline-offset:2px}.mw-root button.mw-primary{color:#fff;background:var(--ink);border-color:var(--ink)}
      .mw-root button.mw-primary:hover:not(:disabled){background:#303645}.mw-root button.mw-accent{background:var(--accent);border-color:var(--accent);color:white}
      .mw-root button.mw-accent:hover:not(:disabled){background:#394fe0}.mw-root button.mw-danger{color:#a41533;border-color:#ffc8d2}
      .mw-root textarea,.mw-root input[type=search],.mw-root select{border:1px solid var(--border);background:white;border-radius:8px;padding:6px 9px}
      .mw-root input[type=checkbox]{accent-color:var(--accent)}.mw-root textarea{width:100%;resize:vertical;display:block}
      .mw-shell,.mw-detail-wrap{display:flex;height:100%;min-height:0;min-width:0}.mw-detail-wrap{flex:1}
      .mw-rail{width:264px;flex:none;min-height:0;background:var(--rail);border-right:1px solid var(--border);display:flex;flex-direction:column}
      .mw-rail-head{display:grid;gap:10px;padding:16px 14px 8px}.mw-rail-head h2{margin:0;white-space:nowrap}
      .mw-row,.mw-header-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
      .mw-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.mw-actions button{white-space:nowrap}
      .mw-record{height:36px}.mw-recording{background:#fff1f2;border:1px solid #fecdd3;border-radius:9px;padding:6px;color:#a41533;display:grid;gap:5px}
      .mw-recording[data-status=paused]{background:#fffbeb;border-color:#fde68a;color:#984c11}.mw-recording .mw-row button:first-child{color:inherit}
      .mw-clock,.mw-stamp{font-variant-numeric:tabular-nums}.mw-search{width:100%;min-width:0}
      .mw-dates{display:flex;gap:2px;background:var(--soft);border-radius:8px;padding:3px}
      .mw-dates button{flex:1;border:0;color:var(--muted);background:transparent;padding:2px;white-space:nowrap}
      .mw-dates button[aria-pressed=true]{color:var(--ink);background:#fff;box-shadow:0 1px 2px #14171f18}
      .mw-root .mw-history,.mw-root .mw-notes ul{list-style:none;margin:0;padding:5px 11px;overflow:auto;min-height:0}
      .mw-history .mw-meeting{width:100%;text-align:left;background:transparent;border-color:transparent;padding:8px 10px}
      .mw-history .mw-meeting[aria-current=true]{background:#eef2ff;border-color:#dce4ff}.mw-meeting strong,.mw-meeting small{display:block}
      .mw-meeting small,.mw-muted{font-size:12px;color:var(--muted)}
      .mw-stage{min-width:0;min-height:0;flex:1;display:flex;flex-direction:column;background:#fff}
      .mw-header{border-bottom:1px solid var(--border);padding:26px 26px 0;flex:none}.mw-header-row{align-items:flex-start;flex-wrap:wrap}
      .mw-tabrow{margin-top:12px;align-items:center}.mw-tabs{display:flex;gap:16px}
      .mw-tabs button{background:transparent;border:0;border-bottom:2px solid transparent;border-radius:0;color:var(--muted);padding:9px 2px;font-size:13px;white-space:nowrap}
      .mw-tabs button[aria-selected=true]{color:var(--ink);border-bottom-color:var(--accent);font-weight:600}
      .mw-more{position:relative}.mw-more summary{display:block;padding:2px 8px;border:1px solid var(--border);border-radius:8px}
      .mw-more summary::-webkit-details-marker{display:none}.mw-more div{position:absolute;right:0;top:100%;z-index:2;padding:4px;background:#fff;
        border:1px solid var(--border);border-radius:9px;box-shadow:0 8px 24px #14171f1a;min-width:175px}
      .mw-more button{display:block;width:100%;border-color:transparent;text-align:left}
      .mw-scroll{overflow:auto;min-height:0;flex:1}.mw-reading,.mw-settings-inner{max-width:960px;margin:0 auto;padding:20px 26px 28px}
      .mw-notice{padding:7px 26px;background:#eef2ff;color:#313c80;border-bottom:1px solid #dce4ff}
      .mw-card{border:1px solid var(--border);border-radius:12px;background:var(--rail);padding:12px;margin-bottom:12px}
      .mw-empty{padding:34px 16px;text-align:center;display:grid;gap:5px}.mw-error{color:#94203a;background:#fff1f2}
      .mw-minutes section{margin:18px 0}.mw-minutes ul{padding-left:19px;margin:4px 0}.mw-minutes li{margin:8px 0}
      .mw-review-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0 10px;border-bottom:1px solid var(--border);font-size:12px}
      .mw-item-meta{display:flex;align-items:center;gap:8px;margin-top:3px}
      .mw-review-label,.mw-consent{display:flex;align-items:baseline;gap:6px}.mw-review-label{width:fit-content}.mw-review-label input,.mw-consent input{flex:none}
      .mw-root .mw-stamp{background:#eef2ff;color:#384dbe;border:1px solid #d4deff;font:11px ui-monospace,monospace;padding:2px 6px;border-radius:5px}
      .mw-notes{padding:0;overflow:hidden}.mw-notes p{padding:0 11px}.mw-notes li{display:flex;align-items:baseline;gap:9px;padding:7px 0;border-bottom:1px solid var(--border)}
      .mw-notes li:last-child{border-bottom:0}.mw-note-text{min-width:0;flex:1;white-space:pre-wrap;cursor:pointer}
      .mw-notes-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;border-bottom:1px solid var(--border);background:#fff}
      .mw-note-inline{flex:1;display:grid;gap:6px}.mw-note-del{border:0!important;background:transparent!important;color:var(--muted)!important;padding:0 4px!important}
      .mw-note-form{display:grid;gap:6px;padding:10px;border-top:1px solid var(--border)}.mw-note-form .mw-actions{justify-content:flex-end}
      .mw-settings-tab{width:100%!important;text-align:left;background:transparent;border-color:transparent!important;padding:8px!important}
      .mw-settings-tab[aria-current=page]{background:#fff!important;border-color:var(--border)!important;font-weight:600}
      .mw-split{width:clamp(235px,32%,376px);min-height:0;flex:none;display:flex;flex-direction:column;background:var(--rail);border-left:1px solid var(--border)}
      .mw-split-head{padding:13px;background:#fff;border-bottom:1px solid var(--border)}.mw-split-body{padding:12px}
      .mw-player{background:var(--rail);border:1px solid var(--border);border-radius:10px;padding:9px;margin-bottom:9px}.mw-player audio{display:block;width:100%;margin-top:6px}
      .mw-transcript,.mw-text{white-space:pre-wrap;font:12px/1.7 ui-monospace,monospace}.mw-transcript>div{padding:4px 0}.mw-transcript .mw-highlight{background:#e9efff;border-radius:5px}
      .mw-pad{position:absolute;z-index:4;right:18px;bottom:82px;max-width:calc(100% - 36px);width:370px;max-height:85%;overflow:auto;padding:10px;
        border:1px solid #d7dde8;border-radius:14px;background:#fff;box-shadow:0 12px 34px #14171f2c}.mw-pad>.mw-row{margin-bottom:9px}.mw-pad .mw-notes ul{max-height:210px}
      .mw-settings-nav{padding:16px 13px;gap:12px}.mw-settings-nav button{width:fit-content}.mw-settings-nav h2{margin:0}
      .mw-settings-nav strong{display:block;border-radius:8px;background:#fff;border:1px solid var(--border);padding:8px}
      .mw-settings .mw-header-row{padding-bottom:14px;border-bottom:1px solid var(--border)}.mw-settings p{margin:3px 0 8px}
      .mw-settings-cards{padding-top:16px}.mw-settings-cards .mw-card{padding:15px}.mw-settings-cards select{display:block;max-width:100%;min-width:min(220px,100%);margin:4px 0 10px}
      .mw-consent{padding:5px 0}.mw-asr{margin-top:7px}
      @container meeting-main (max-width:960px){.mw-rail{width:224px}.mw-header,.mw-reading,.mw-settings-inner{padding-left:16px;padding-right:16px}}
      @container meeting-main (max-width:790px){.mw-split{position:absolute;z-index:3;top:0;right:0;bottom:0;width:min(365px,100%);box-shadow:0 8px 32px #14171f22}}
      @container meeting-main (max-width:540px){.mw-shell{flex-direction:column}.mw-rail{width:100%;max-height:45%;border-right:0;border-bottom:1px solid var(--border)}
        .mw-detail-wrap{height:auto;overflow:hidden}.mw-header{padding-top:10px}.mw-rail-head{padding:8px 12px;gap:5px}.mw-settings-nav{padding:8px 12px;gap:5px}}
    `;

    const inject = ['slots', 'connection', 'layout', 'sessions', 'uiWorkspace', 'conversation', 'workspaces'];
    return { apply, inject };
  },
});
