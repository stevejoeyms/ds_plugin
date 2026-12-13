// DSH rc.5 loads this browser export as a classic script.
window.__ModuleLoader__.load({
  id: 'meeting-handoff',
  factory() {
    // The Workspace sidebar uses the same mainView reference source to locate
    // the current Session even while a different main panel is displayed.
    function currentWorkspaceId(sessions, workspaces) {
      const main = Object.values(sessions.list.getSnapshot().byId)
        .find((session) => session.retainedBy.mainView > 0);
      if (!main) return undefined;
      return workspaces.list.getSnapshot().items
        .find((workspace) => workspace.sessionIds.includes(main.id))?.workspaceId;
    }

    /**
     * Open a fresh DSH Session with an editable, unsent meeting draft.
     * On rejection the caller should keep the prompt available for manual copy.
     */
    async function continueMeeting(ctx, prompt) {
      if (typeof prompt !== 'string' || !prompt.trim()) {
        throw new Error('没有可继续处理的会议内容。');
      }

      const { layout, sessions, workspaces, uiWorkspace, conversation } = ctx ?? {};
      const input = conversation?.input;
      if (typeof layout?.beginNavigation !== 'function'
        || typeof sessions?.list?.getSnapshot !== 'function'
        || typeof sessions?.create !== 'function'
        || typeof sessions?.retain !== 'function'
        || typeof workspaces?.list?.getSnapshot !== 'function'
        || typeof uiWorkspace?.openSession !== 'function'
        || typeof input?.requestDraftInitialization !== 'function') {
        throw new Error('当前 DSH 不支持直接打开会议草稿，请手动复制到新会话。');
      }

      const workspaceId = currentWorkspaceId(sessions, workspaces);
      const navigation = layout.beginNavigation();
      // Omit sessionId so the controller does not reuse a blank holding a draft.
      // Without a current Workspace, let the Host choose its default directory.
      const sessionId = await sessions.create(workspaceId === undefined ? {} : { workspaceId });
      if (navigation.aborted) {
        throw new Error('已切换页面，会议内容未写入草稿。');
      }

      // The draft hook takes a live binding, not a raw id or a mounted editor.
      const reference = sessions.retain(sessionId, { source: 'meetingHandoff' });
      try {
        if (navigation.aborted) {
          throw new Error('已切换页面，会议内容未写入草稿。');
        }
        if (input.requestDraftInitialization(reference.binding, { prompt, whenDraftExists: 'keep' }) !== 'applied') {
          throw new Error('未能写入会话草稿，请手动复制会议内容。');
        }
        // openSession takes over ownership before the temporary reference is released.
        uiWorkspace.openSession(sessionId);
        return { sessionId };
      } finally {
        reference.release();
      }
    }

    return { continueMeeting };
  },
});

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
      ready: '已生成', failed: '处理失败', starting: '正在开始录音…', recording: '录音中',
      pausing: '正在暂停…', paused: '已暂停', resuming: '正在恢复…', stopping: '正在停止并保存…' };
    const SCENES = { 'meeting-minutes': '通用纪要', 'meeting-requirements-review': '需求评审',
      'meeting-client-discovery': '客户访谈', 'meeting-project-sync': '项目同步', 'meeting-tech-design': '技术方案' };
    const DEFAULT_TEMPLATES = [
      { id: 'meeting-minutes', name: '通用纪要', builtin: true, isDefaultFallback: true, trigger: '通用会议与无法归类的讨论（默认兜底）', prompt: '按核心摘要、已确认决策、行动项与未决问题结构化输出。' },
      { id: 'meeting-requirements-review', name: '需求评审', builtin: true, isDefaultFallback: false, trigger: 'PRD/BRD 评审、口径对齐与范围变更', prompt: '重点提取已确认业务口径、BRD 差异候选与 UAT 验证点。' },
      { id: 'meeting-client-discovery', name: '客户访谈', builtin: true, isDefaultFallback: false, trigger: '客户需求调研、痛点访谈与反馈同步', prompt: '重点区分客户原声诉求、已承诺事项与待内部评估项。' },
      { id: 'meeting-project-sync', name: '项目同步', builtin: true, isDefaultFallback: false, trigger: '项目周会、里程碑对齐与风险同步', prompt: '重点提取交付节点变更、跨团队阻塞风险与跟进人。' },
      { id: 'meeting-tech-design', name: '技术方案', builtin: true, isDefaultFallback: false, trigger: '架构评审、接口设计与技术选型', prompt: '重点提取技术选型结论、架构约束与兼容边界。' },
    ];
    const resolvedTemplates = (settings) => Array.isArray(settings?.templates) && settings.templates.length ? settings.templates : DEFAULT_TEMPLATES;
    const resolvedPeople = (settings) => Array.isArray(settings?.keyPeople) ? settings.keyPeople : [];
    const STAMP = /^\s*(?:\[((?:\d+:)?\d+:[0-5]\d)(?:\s*[-–—]\s*(?:\d+:)?\d+:[0-5]\d)?\]|((?:\d+:)?\d+:[0-5]\d)(?=\s))/;
    const processing = (status) => ['queued', 'transcribing', 'summarizing'].includes(status);
    const recording = (status) => ['starting', 'recording', 'pausing', 'paused', 'resuming', 'stopping'].includes(status);
    const canPauseResume = (status) => status === 'recording' || status === 'paused';
    const canStop = (status) => ['starting', 'recording', 'pausing', 'paused', 'resuming'].includes(status);
    const rows = (value) => Array.isArray(value) ? value : [];
    const text = (value) => typeof value === 'string' ? value : '';
    const button = (label, props = {}) => h('button', { type: 'button', ...props }, label);
    const message = (error) => error?.message || '操作失败，请重试。';
    const DAY_GROUP_LABELS = { today: '今天', yesterday: '昨天', earlier: '更早' };
    const SPEECH_PHASE_LABELS = { ready: '就绪', standby: '就绪', preparing: '正在准备', downloading: '正在下载', extracting: '正在解压校验', unprepared: '未准备', unavailable: '宿主未启用', failed: '准备失败', cancelled: '已取消' };
    const SPEECH_REASON_LABELS = { http: '模型下载 HTTP 请求失败', network: '网络连接失败', timeout: '下载超时', integrity: '文件校验失败', execution: '执行受阻', storage: '本地存储写入失败', unknown: '未知错误' };
    const NOTE_DRAFTS = new Map();

    function Icon({ name, size = 14 }) {
      const paths = {
        mic: [h('rect', { key: 'a', x: 9, y: 2.5, width: 6, height: 12.5, rx: 3 }), h('path', { key: 'b', d: 'M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-3 0h6' })],
        plus: [h('path', { key: 'a', d: 'M12 5v14M5 12h14' })],
        settings: [h('circle', { key: 'a', cx: 12, cy: 12, r: 3 }), h('path', { key: 'b', d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' })],
        search: [h('circle', { key: 'a', cx: 11, cy: 11, r: 7 }), h('path', { key: 'b', d: 'm20 20-3.5-3.5' })],
        copy: [h('rect', { key: 'a', x: 9, y: 9, width: 11, height: 11, rx: 2 }), h('path', { key: 'b', d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' })],
        chat: [h('path', { key: 'a', d: 'M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z' })],
        more: [h('circle', { key: 'a', cx: 5, cy: 12, r: 1.5, fill: 'currentColor', stroke: 'none' }), h('circle', { key: 'b', cx: 12, cy: 12, r: 1.5, fill: 'currentColor', stroke: 'none' }), h('circle', { key: 'c', cx: 19, cy: 12, r: 1.5, fill: 'currentColor', stroke: 'none' })],
        split: [h('rect', { key: 'a', x: 3, y: 4, width: 18, height: 16, rx: 2.5 }), h('path', { key: 'b', d: 'M13 4v16' })],
        chevronDown: [h('path', { key: 'a', d: 'm6 9 6 6 6-6' })],
        play: [h('polygon', { key: 'a', points: '7 5 19 12 7 19 7 5', fill: 'currentColor', stroke: 'none' })],
        pause: [h('rect', { key: 'a', x: 6, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' }), h('rect', { key: 'b', x: 14, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' })],
        stop: [h('rect', { key: 'a', x: 6, y: 6, width: 12, height: 12, rx: 2, fill: 'currentColor', stroke: 'none' })],
        note: [h('path', { key: 'a', d: 'M12 20h9' }), h('path', { key: 'b', d: 'M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z' })],
        pin: [h('path', { key: 'a', d: 'M15 3h6v6' }), h('path', { key: 'b', d: 'M10 14 21 3' }), h('path', { key: 'c', d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' })],
        close: [h('path', { key: 'a', d: 'M18 6 6 18M6 6l12 12' })],
        back: [h('path', { key: 'a', d: 'M19 12H5m6-7-7 7 7 7' })],
        send: [h('path', { key: 'a', d: 'M12 19V5m-6 6 6-6 6 6' })],
        check: [h('path', { key: 'a', d: 'M20 6 9 17l-5-5' })],
        alert: [h('circle', { key: 'a', cx: 12, cy: 12, r: 9 }), h('path', { key: 'b', d: 'M12 8v4m0 4h.01' })],
        eye: [h('path', { key: 'a', d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z' }), h('circle', { key: 'b', cx: 12, cy: 12, r: 3 })],
        eyeOff: [h('path', { key: 'a', d: 'M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a18.4 18.4 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22' })],
        collapse: [h('path', { key: 'a', d: 'M5 12h14' })],
        open: [h('path', { key: 'a', d: 'M14 3h7v7M10 14 21 3M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5' })],
      };
      return h('svg', {
        className: 'mw-ico', width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, ...(paths[name] || []));
    }

    function Toast({ notice, onDismiss }) {
      if (!notice?.text) return null;
      const tone = notice.tone || 'info';
      return h('div', { className: 'mw-toast is-' + tone, role: tone === 'error' ? 'alert' : 'status' },
        tone === 'success' && h(Icon, { name: 'check', size: 13 }),
        tone === 'error' && h(Icon, { name: 'alert', size: 13 }),
        h('span', null, notice.text),
        tone === 'error' && onDismiss && h('button', { type: 'button', className: 'mw-toast-close', 'aria-label': '关闭提示', onClick: onDismiss },
          h(Icon, { name: 'close', size: 12 })));
    }

    function loadStoredOrbPos() {
      try {
        if (typeof localStorage === 'undefined' || typeof window === 'undefined') return null;
        const raw = localStorage.getItem('mw.orbPos');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!Number.isFinite(parsed?.left) || !Number.isFinite(parsed?.top)) return null;
        return clampOrbPos(parsed.left, parsed.top);
      } catch { return null; }
    }
    function clampOrbPos(left, top) {
      const w = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
      const hgt = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800;
      return {
        left: Math.max(12, Math.min(Math.max(12, w - 60), Math.round(left))),
        top: Math.max(12, Math.min(Math.max(12, hgt - 60), Math.round(top))),
      };
    }
    function notesDifferFromArtifact(notes, artifact) {
      const liveNotes = rows(notes).map((n) => text(n?.text).trim()).filter(Boolean);
      if (!liveNotes.length) return false;
      if (!artifact) return true;
      const syncedNotes = rows(artifact.user_notes).map((n) => text(n?.text).trim()).filter(Boolean);
      if (liveNotes.length !== syncedNotes.length) return true;
      return liveNotes.some((item, idx) => item !== syncedNotes[idx]);
    }

    function resolveCreatePortal() {
      try {
        return typeof require === 'function' ? require('react-dom')?.createPortal ?? null : null;
      } catch {
        return null;
      }
    }

    function usePopoverDismiss(openKey, ref, onClose) {
      useEffect(() => {
        if (!openKey) return;
        const el = ref.current;
        const doc = el?.ownerDocument || (typeof document !== 'undefined' ? document : null);
        const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);
        if (el && win && typeof el.getBoundingClientRect === 'function') {
          el.style.left = ''; el.style.right = ''; el.style.top = ''; el.style.bottom = '';
          el.style.marginTop = ''; el.style.marginBottom = '';
          const rect = el.getBoundingClientRect();
          if (rect.right > (win.innerWidth || 0) - 16) { el.style.left = 'auto'; el.style.right = '0'; }
          if (rect.bottom > (win.innerHeight || 0) - 16) { el.style.top = 'auto'; el.style.bottom = '100%'; el.style.marginTop = '0'; el.style.marginBottom = '4px'; }
        }
        if (!doc) return;
        const onPointerDown = (event) => {
          if (event.target?.closest?.('[data-popover-trigger]')) return;
          if (ref.current && !ref.current.contains(event.target)) onClose();
        };
        const onKeyDown = (event) => {
          if (event.key === 'Escape') onClose();
        };
        doc.addEventListener('pointerdown', onPointerDown);
        doc.addEventListener('keydown', onKeyDown);
        return () => {
          doc.removeEventListener('pointerdown', onPointerDown);
          doc.removeEventListener('keydown', onKeyDown);
        };
      }, [openKey, ref, onClose]);
    }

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
      if (!response.ok) {
        const err = new Error([response.error?.code, response.error?.message].filter(Boolean).join('：') || '操作失败。');
        err.isBusinessError = true;
        err.code = response.error?.code;
        throw err;
      }
      return response.value;
    }

    function isTransportError(error) {
      if (!error || error.isBusinessError) return false;
      const msg = String(error.message || '');
      return error.name === 'TypeError' || error.name === 'AbortError' || error.name === 'TimeoutError' ||
        /fetch|network|ECONNRESET|ECONNABORTED|socket hang up|timeout|timed out|502|503|504/i.test(msg);
    }

    const recordingFault = (meeting) => ['stale', 'failed'].includes(meeting?.recordingHealth);
    // A warning can be non-fatal (one degraded track) or fatal (stale/failed recorder).
    const recordingWarning = (meeting) => meeting?.warning
      || (recordingFault(meeting) ? '录音设备状态异常，请核对录音。' : '');

    // The shell owns recording state and mutations so opening another main panel cannot stop the poll or abort an action.
    function createRecordingStore(ctx) {
      let confirmTarget = null;
      let pendingReadyBubble = null;
      const dismissedTeamsCalls = new Set();
      let snapshot = { ready: false, live: null, liveDetail: null, lastId: null, busy: '', queuedAction: '',
        confirming: null, pollError: '', detailWarn: '', actionError: '', noteError: '', resultWarning: '', open: null, confirmAction: null,
        padOpen: false, readyBubble: null, teamsPrompt: null };
      let life, readController, timer, teamsAt = 0, queuedIntent = null, listFailCount = 0, detailFailCount = 0;
      const processingIds = new Set();
      const dismissedBubbleIds = new Set();
      const listeners = new Set();
      function publish(fields) {
        snapshot = { ...snapshot, ...fields };
        for (const listener of listeners) listener();
      }
      const nextOpId = () => (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(36).slice(2);
      const hasSkippedStartConfirm = () => { try { return typeof localStorage !== 'undefined' && localStorage.getItem('mw.skipStartConfirm') === '1'; } catch { return false; } };
      async function confirmByPolling(action, targetId, clientOpId) {
        const deadline = Date.now() + 10000;
        let retried = false;
        const startedAt = Date.now();
        while (Date.now() < deadline && life && !life.signal.aborted) {
          if (action !== 'stop' && queuedIntent?.action === 'stop') return { status: 'preempted', id: targetId };
          try {
            const list = await call(ctx, 'list', {});
            if (Array.isArray(list)) {
              const found = targetId ? list.find(x => x.id === targetId) : list.find(x => recording(x.status));
              if (action === 'start' && found && ['starting', 'recording', 'paused'].includes(found.status)) {
                return { status: 'confirmed', id: found.id, nextStatus: found.status };
              }
              if (found?.status === 'failed') {
                throw Object.assign(new Error(found.error || '录音操作失败。'), { isBusinessError: true });
              }
              if (action === 'pause' && found && ['pausing', 'paused'].includes(found.status)) {
                return { status: 'confirmed', id: found.id, nextStatus: found.status };
              }
              if (action === 'resume' && found && ['resuming', 'recording'].includes(found.status)) {
                return { status: 'confirmed', id: found.id, nextStatus: found.status };
              }
              if (action === 'stop' && (!found || !recording(found.status) || found.status === 'stopping')) {
                return { status: 'confirmed', id: targetId || found?.id || null, nextStatus: found?.status ?? 'queued' };
              }
            }
          } catch (err) {
            if (err?.isBusinessError) throw err;
          }
          if (!retried && Date.now() - startedAt >= 1500) {
            retried = true;
            try {
              const body = action === 'start' ? { action, confirmed: true, clientOpId } : { action, id: targetId };
              const val = await call(ctx, 'record', body);
              if (val?.id || targetId) return { status: 'confirmed', id: val?.id ?? targetId, nextStatus: val?.status };
            } catch (err) {
              if (err?.isBusinessError) throw err;
            }
          }
          await new Promise(r => setTimeout(r, 500));
        }
        throw new Error('操作已提交，但暂未确认状态，请稍后刷新查看。');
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
          let newlyReady = null;
          for (const item of list) {
            if (processing(item.status)) processingIds.add(item.id);
            else if (processingIds.has(item.id)) {
              processingIds.delete(item.id);
              if (item.status === 'ready' && item.hasArtifact && !dismissedBubbleIds.has(item.id)) {
                newlyReady = { id: item.id, title: meetingTitle(item) };
              }
            }
          }
          listFailCount = 0;
          let live = list.find((item) => recording(item.status)) ?? null;
          let liveDetail = snapshot.liveDetail?.id === live?.id ? snapshot.liveDetail : null;
          let pollError = '';
          let detailWarn = '';
          if (live && live.status !== 'starting') {
            try {
              const detail = await call(ctx, 'get', { id: live.id }, read.signal);
              detailFailCount = 0;
              if (recording(detail.status)) {
                live = { ...live, status: detail.status, recordingHealth: detail.recordingHealth,
                  warning: detail.warning, recordingElapsedMs: detail.recordingElapsedMs,
                  recordingTelemetry: detail.recordingTelemetry ?? null, receivedAt: Date.now() };
                liveDetail = detail;
              } else {
                live = null;
                liveDetail = null;
              }
            } catch (error) {
              // Transient network jitter while list confirms recording stays non-fatal so Stop/Pause remain active.
              detailFailCount += 1;
              if (isTransportError(error) && detailFailCount < 3) {
                detailWarn = '录音详情同步抖动，正在重试…';
              } else {
                pollError = '无法读取录音详情：' + message(error);
              }
              if (live.id === snapshot.live?.id) {
                const faulted = recordingFault(snapshot.live);
                live = { ...live, recordingElapsedMs: snapshot.live.recordingElapsedMs, recordingTelemetry: faulted ? null : (snapshot.live.recordingTelemetry ?? null), receivedAt: snapshot.live.receivedAt };
              }
            }
          } else {
            detailFailCount = 0;
          }
          if (!read.signal.aborted) {
            const last = list.find((item) => item.id === snapshot.lastId);
            const resultWarning = !live && last && last.status === 'failed' ? (last.error || last.warning || '') : '';
            const staleStopConfirm = snapshot.confirmAction === 'stop' && (!live || (confirmTarget?.meetingId && confirmTarget.meetingId !== live.id));
            if (staleStopConfirm) confirmTarget = null;
            if (newlyReady) pendingReadyBubble = newlyReady;
            const nextBubble = !live ? (pendingReadyBubble && !dismissedBubbleIds.has(pendingReadyBubble.id) ? pendingReadyBubble : snapshot.readyBubble) : null;
            if (!live && nextBubble) pendingReadyBubble = null;
            publish({ ready: true, live, liveDetail, lastId: live?.id ?? snapshot.lastId,
              pollError, detailWarn, resultWarning, readyBubble: nextBubble,
              ...(staleStopConfirm ? { confirmAction: null } : {}),
              padOpen: live ? snapshot.padOpen : false, ...(live ? {} : { noteError: '' }) });
          }
          // Teams reminder is best-effort: never let the probe affect recording state or pollError.
          if (!read.signal.aborted && !live && Date.now() - teamsAt >= 5000) {
            teamsAt = Date.now();
            try {
              const status = await call(ctx, 'teams_status', {}, read.signal);
              const p = status?.prompt ?? null;
              if (!read.signal.aborted) publish({ teamsPrompt: p && !dismissedTeamsCalls.has(p.callId) ? p : null });
            } catch {
              if (!read.signal.aborted) publish({ teamsPrompt: null });
            }
          } else if (live && snapshot.teamsPrompt) {
            publish({ teamsPrompt: null });
          }
        } catch (error) {
          if (!read.signal.aborted) {
            listFailCount += 1;
            if (snapshot.live && isTransportError(error) && listFailCount < 3) {
              publish({ detailWarn: '网络波动，正在重连…', pollError: '' });
            } else {
              publish({ pollError: '无法读取录音状态：' + message(error), detailWarn: '' });
            }
          }
        } finally {
          if (readController === read && !read.signal.aborted && life === owner) timer = setTimeout(poll, 2500);
        }
      }
      async function executeAction(action) {
        const { live, ready, busy, pollError } = snapshot;
        if (!life || life.signal.aborted) return { status: 'ignored', reason: 'unmounted' };
        if (busy) return { status: 'ignored', reason: 'busy' };
        if (action === 'start' && (!ready || live || pollError)) return { status: 'ignored', reason: 'not_ready' };
        if (action !== 'start' && !canStop(live?.status)) return { status: 'ignored', reason: 'not_recording' };
        if ((action === 'pause' || action === 'resume') && (pollError || recordingFault(live) || !canPauseResume(live?.status))) {
          return { status: 'ignored', reason: 'cannot_pause_resume' };
        }
        readController?.abort();
        clearTimeout(timer);
        const clientOpId = action === 'start' ? nextOpId() : undefined;
        const targetId = live?.id;
        publish({ busy: action, actionError: '', resultWarning: '', confirmAction: null, confirming: null });
        let returned = { status: 'ignored', reason: 'failed' };
        try {
          // Do not tie user-initiated record mutations to mount()'s AbortController so route switches never abort stop/start.
          const body = action === 'start' ? { action, confirmed: true, clientOpId } : { action, id: targetId };
          let value;
          try {
            value = await call(ctx, 'record', body);
          } catch (error) {
            if (!isTransportError(error)) throw error;
            publish({ confirming: { action, id: targetId ?? null } });
            const confirmed = await confirmByPolling(action, targetId, clientOpId);
            if (confirmed.status === 'preempted') {
              returned = { status: 'preempted', action };
              return returned;
            }
            value = { id: confirmed.id, status: confirmed.nextStatus };
          }
          const id = value?.id ?? targetId;
          if (!id) throw new Error('未返回录音会议。请在历史中查看录音状态。');
          const defaultStatus = action === 'start' ? 'recording' : action === 'pause' ? 'pausing' : action === 'resume' ? 'resuming' : 'stopping';
          const nextStatus = value?.status || defaultStatus;
          const nextLive = action === 'stop' ? null : { ...live, id,
            status: nextStatus,
            recordingElapsedMs: action === 'start' ? 0 : live?.recordingElapsedMs ?? 0, receivedAt: Date.now() };
          publish({
            lastId: id,
            live: nextLive,
            liveDetail: action === 'stop' ? null : snapshot.liveDetail,
            padOpen: action === 'stop' ? false : snapshot.padOpen,
            noteError: action === 'stop' ? '' : snapshot.noteError,
            confirming: null,
          });
          returned = { status: 'dispatched', id, nextStatus };
          return returned;
        } catch (error) {
          publish({ actionError: message(error), confirming: null });
          return { status: 'failed', error };
        } finally {
          const next = queuedIntent;
          queuedIntent = null;
          publish({ busy: '', queuedAction: '' });
          if (next && life && !life.signal.aborted) {
            void executeAction(next.action);
          } else if (life && !life.signal.aborted) {
            void poll();
          }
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
        setPadOpen(padOpen) {
          const next = Boolean(padOpen && snapshot.live);
          publish({ padOpen: next, ...(next ? {} : { noteError: '' }) });
        },
        dismissBubble() {
          if (snapshot.readyBubble?.id) dismissedBubbleIds.add(snapshot.readyBubble.id);
          publish({ readyBubble: null });
        },
        async dismissTeams(mode = 'call') {
          const prompt = snapshot.teamsPrompt;
          if (prompt?.callId && mode === 'call') dismissedTeamsCalls.add(prompt.callId);
          publish({ teamsPrompt: null });
          if (!prompt) return;
          try { await call(ctx, 'teams_dismiss', { callId: prompt.callId, mode }); } catch { /* reminder is advisory */ }
        },
        startFromTeams() {
          const callId = snapshot.teamsPrompt?.callId || null;
          publish({ teamsPrompt: null });
          return this.act('start', { requireConfirm: true, teamsCallId: callId });
        },
        cancelConfirm() {
          const teamsCallId = confirmTarget?.teamsCallId;
          confirmTarget = null;
          publish({ confirmAction: null });
          if (teamsCallId) {
            dismissedTeamsCalls.add(teamsCallId);
            void call(ctx, 'teams_dismiss', { callId: teamsCallId, mode: 'call' }).catch(() => {});
          }
        },
        confirmPending() {
          const action = snapshot.confirmAction;
          const target = confirmTarget;
          if (!action) return Promise.resolve({ status: 'ignored', reason: 'no_pending_confirm' });
          if (action === 'stop' && target?.meetingId && snapshot.live?.id !== target.meetingId) {
            confirmTarget = null;
            publish({ confirmAction: null });
            return Promise.resolve({ status: 'ignored', reason: 'meeting_changed' });
          }
          confirmTarget = null;
          return this.act(action, { confirmed: true });
        },
        async saveLiveNote(textValue, noteId) {
          const id = snapshot.live?.id;
          if (!id) return false;
          try {
            const updated = await call(ctx, 'note', { id, text: textValue, ...(noteId ? { noteId } : {}) });
            if (updated && Array.isArray(updated.notes)) publish({ liveDetail: updated, noteError: '', actionError: '' });
            return true;
          } catch (error) {
            publish({ noteError: message(error) });
            return false;
          }
        },
        act(action, options = {}) {
          if (!life || life.signal.aborted) return Promise.resolve({ status: 'ignored', reason: 'unmounted' });
          const { live, ready, busy, pollError } = snapshot;
          if (action === 'stop') {
            if (!canStop(live?.status) && busy !== 'start' && busy !== 'pause' && busy !== 'resume') {
              return Promise.resolve({ status: 'ignored', reason: 'not_recording' });
            }
            if (!options.confirmed) {
              confirmTarget = { meetingId: live?.id ?? null, status: live?.status ?? null };
              publish({ confirmAction: 'stop' });
              return Promise.resolve({ status: 'confirming', action: 'stop' });
            }
            if (busy) {
              queuedIntent = { action: 'stop', confirmed: true };
              publish({ queuedAction: 'stop', confirmAction: null });
              return Promise.resolve({ status: 'preempting', action: 'stop' });
            }
            return executeAction('stop');
          }
          if (action === 'start' && !options.confirmed && (options.requireConfirm || !hasSkippedStartConfirm())) {
            if (busy) return Promise.resolve({ status: 'ignored', reason: 'busy' });
            if (!ready || live || pollError) return Promise.resolve({ status: 'ignored', reason: 'not_ready' });
            confirmTarget = { meetingId: null, status: 'idle', teamsCallId: options.teamsCallId || null };
            publish({ confirmAction: 'start' });
            return Promise.resolve({ status: 'confirming', action: 'start' });
          }
          if (busy) {
            if (queuedIntent?.action === 'stop') return Promise.resolve({ status: 'ignored', reason: 'stopping' });
            if (action === 'pause' || action === 'resume') {
              queuedIntent = { action, confirmed: true };
              publish({ queuedAction: action });
              return Promise.resolve({ status: 'queued', action });
            }
            return Promise.resolve({ status: 'ignored', reason: 'busy' });
          }
          return executeAction(action);
        },
      };
    }

    // Five bars driven by the recorder's real RMS telemetry. Until the sidecar reports a
    // level the CSS animation stays in charge, so nothing regresses on older builds.
    const SILENCE_RMS = 10 ** (-55 / 20);
    // A pinned endpoint has to be quiet this long before the chip calls it muted. One 1.5 s
    // window is an ordinary gap in a conversation.
    const SILENT_SUSTAINED_MS = 10000;
    function VolMeter({ active, paused, level, label, track }) {
      const live = Boolean(active && !paused);
      const metered = live && Number.isFinite(level);
      let lit = 0;
      if (metered && level >= SILENCE_RMS) {
        const db = Math.max(-55, Math.min(-10, 20 * Math.log10(level)));
        lit = Math.max(1, Math.min(5, Math.ceil(((db + 55) / 45) * 5)));
      }
      return h('span', { className: 'mw-vol-wrap', 'data-track': track || undefined },
        label && h('span', { className: 'mw-vol-label' }, label),
        h('span', {
          className: 'mw-vol-meter' + (metered ? ' is-live is-metered' : ''),
          'aria-hidden': true,
          'data-level': Number.isFinite(level) ? Number(level).toFixed(4) : '',
        }, [0, 1, 2, 3, 4].map((index) => h('i', { key: index, className: index < lit ? 'is-on' : undefined }))));
    }

    function DualTelemetry({ meeting, compact = false }) {
      if (!meeting || !recording(meeting.status) || recordingFault(meeting)) return null;
      const tel = meeting.recordingTelemetry || {};
      const active = meeting.status === 'recording';
      const paused = meeting.status === 'paused';
      const hasDisk = tel.diskFreeMb != null && tel.diskFreeMb !== '' && Number.isFinite(Number(tel.diskFreeMb)) && Number(tel.diskFreeMb) >= 0;
      const freeMb = hasDisk ? Number(tel.diskFreeMb) : NaN;
      const lowDisk = hasDisk && freeMb < 500;
      const critDisk = hasDisk && freeMb < 150;
      const sysDegraded = tel.sysState && tel.sysState !== 'ok';
      const micDegraded = tel.micState && tel.micState !== 'ok';
      // The banner carries a concise warning in either mode and auto-clears on sound.
      // Keep the meter chip pinned-only to avoid repeating it in orb/notes surfaces.
      // The recorder reports how long the endpoint has been continuously silent, so a momentary
      // gap never paints "系统无声"; the chip clears as soon as sound resumes.
      const silentMs = Number(tel.sysSilentMs);
      const sysSilent = active && tel.sysFollow === false && Number.isFinite(silentMs) && silentMs >= SILENT_SUSTAINED_MS
        && Number(meeting.recordingElapsedMs) > 25000;
      return h('span', { className: 'mw-telemetry' },
        h(VolMeter, { active, paused, level: tel.micRms, label: '麦', track: 'mic' }),
        h(VolMeter, { active, paused, level: tel.sysRms, label: '扬', track: 'sys' }),
        !compact && (lowDisk || critDisk) && h('span', {
          className: 'mw-disk-badge' + (critDisk ? ' is-crit' : ' is-warn'),
          title: '可用磁盘空间',
        }, freeMb >= 1024 ? (freeMb / 1024).toFixed(1) + ' GB' : Math.round(freeMb) + ' MB'),
        sysSilent && h('span', { className: 'mw-chip warn', title: '指定设备持续静音：请确认会议声音正从该设备播出，或改回「自动」' }, '系统无声'),
        (micDegraded || sysDegraded) && h('span', { className: 'mw-chip warn', title: '单轨采集降级' },
          sysDegraded ? '扬声降级' : '麦克降级'));
    }

    function RecordControls({ state, onAction, disabled }) {
      const { live, busy, queuedAction, confirming, ready, pollError } = state;
      const blocked = Boolean(busy || disabled);
      if (live?.status === 'starting') return null;
      if (!live) return h('button', { type: 'button', className: 'mw-primary mw-record', disabled: blocked || !ready || Boolean(pollError),
        onClick: () => onAction('start') }, h(Icon, { name: 'mic', size: 14 }), '开始录音');
      const pausing = busy === 'pause' || live.status === 'pausing' || queuedAction === 'pause';
      const resuming = busy === 'resume' || live.status === 'resuming' || queuedAction === 'resume';
      const stopping = busy === 'stop' || live.status === 'stopping' || queuedAction === 'stop';
      const pauseLabel = stopping ? '正在停止并保存…' : pausing ? '正在暂停…' : resuming ? '正在恢复…'
        : live.status === 'paused' ? '继续录音' : '暂停录音';
      const pauseDisabled = Boolean(disabled || busy || !canPauseResume(live.status) || pollError || recordingFault(live));
      const stopDisabled = Boolean(disabled || stopping || !canStop(live.status));
      return h('div', { className: 'mw-actions' },
        h('button', { type: 'button', disabled: pauseDisabled,
          onClick: () => onAction(live.status === 'paused' ? 'resume' : 'pause') },
          h(Icon, { name: live.status === 'paused' ? 'play' : 'pause', size: 12 }), pauseLabel),
        h('button', { type: 'button', className: 'mw-danger', disabled: stopDisabled, onClick: () => onAction('stop') },
          h(Icon, { name: 'stop', size: 11 }), stopping ? '正在停止并保存…' : '结束录音'),
        confirming && h('small', { className: 'mw-muted', role: 'status' }, '已提交，正在确认…'));
    }

    // The bar folds back into the orb after this long without pointer or keyboard attention,
    // so it never parks itself over someone's notes for a whole meeting.
    const COLLAPSE_MS = 5000;

    function RecordingOverlay({ ctx, recorder }) {
      const state = useSyncExternalStore(recorder.subscribe, recorder.getSnapshot);
      const [expanded, setExpanded] = useState(false);
      const [orbPos, setOrbPos] = useState(loadStoredOrbPos);
      const [padPos, setPadPos] = useState(null);
      const [padSize, setPadSize] = useState(null);
      const [rememberSkipStart, setRememberSkipStart] = useState(false);
      const [pipWin, setPipWin] = useState(null);
      const [pipNotice, setPipNotice] = useState('');
      const [nativeReady, setNativeReady] = useState(false);
      const nativeReadyRef = useRef(false);
      const nativeSupportedRef = useRef(false);
      const nativeRevision = useRef(0);
      const nativeErrorRef = useRef('');
      const orb = useRef(null);
      const dock = useRef(null);
      const padRef = useRef(null);
      const pipWinRef = useRef(null);
      const pipOpeningRef = useRef(false);
      const unmountedRef = useRef(false);
      const orbDraggedRef = useRef(false);
      const hoveredRef = useRef(false);
      const collapseTimer = useRef(null);
      const seenNotice = useRef('');
      const dismissedNotice = useRef('');
      const foldRef = useRef(() => {});
      const panelId = useId();
      useEffect(() => recorder.mount(), [recorder]);
      const { live, liveDetail, busy, ready, pollError, detailWarn, actionError, noteError, resultWarning, lastId, confirmAction, confirming, padOpen, readyBubble, teamsPrompt } = state;
      useEffect(() => { if (!confirmAction) setRememberSkipStart(false); }, [confirmAction]);
      const portal = pipWin && !pipWin.closed ? resolveCreatePortal() : null;
      const pipActive = Boolean(pipWin && !pipWin.closed && typeof portal === 'function');
      // Only actionable notices pop the bar open; a transient detail-sync retry is shown
      // inside the bar but never interrupts.
      const rawNotice = [actionError, pollError, recordingWarning(live), resultWarning].filter(Boolean).join('\n');
      const noticeKey = rawNotice ? (live?.id || 'idle') + ':' + rawNotice : '';
      const closePip = useCallback(() => {
        const win = pipWinRef.current;
        pipWinRef.current = null;
        setPipWin(null);
        if (win && !win.closed) {
          try { win.close(); } catch {}
        }
      }, []);
      const clearCollapse = () => { clearTimeout(collapseTimer.current); collapseTimer.current = null; };
      const unfold = useCallback(() => { clearCollapse(); setExpanded(true); }, []);
      // Folding by hand remembers the notice on screen, so the same one does not pop the bar
      // open again. Folding by timer does not.
      const fold = useCallback((byUser) => {
        clearCollapse();
        if (byUser) dismissedNotice.current = noticeKey;
        // Walk focus back to the orb only when it was inside the bar, never out of another field.
        const active = dock.current?.ownerDocument?.activeElement;
        if (expanded && active && dock.current.contains(active)) orb.current?.focus({ preventScroll: true });
        setExpanded(false);
      }, [expanded, noticeKey]);
      useEffect(() => { foldRef.current = fold; }, [fold]);
      const scheduleCollapse = useCallback((delay = COLLAPSE_MS) => {
        clearTimeout(collapseTimer.current);
        collapseTimer.current = setTimeout(() => {
          collapseTimer.current = null;
          const s = recorder.getSnapshot();
          if (s.padOpen || s.confirmAction || pipActive) return;
          // Keyboard users keep the bar while focus is inside it.
          const active = dock.current?.ownerDocument?.activeElement;
          if (active && dock.current.contains(active)) { scheduleCollapse(); return; }
          foldRef.current(false);
        }, delay);
      }, [pipActive, recorder]);
      useEffect(() => {
        if (!expanded || padOpen || pipActive || confirmAction) return;
        if (!hoveredRef.current) scheduleCollapse();
        return clearCollapse;
      }, [expanded, padOpen, pipActive, confirmAction, live?.id, live?.status, scheduleCollapse]);
      // A new notice opens the bar once so it is actually seen; the orb badge keeps the signal.
      useEffect(() => {
        if (!noticeKey || noticeKey === seenNotice.current) return;
        seenNotice.current = noticeKey;
        if (noticeKey !== dismissedNotice.current && !padOpen) unfold();
      }, [noticeKey, padOpen, unfold]);
      useEffect(() => {
        unmountedRef.current = false;
        const onHostHide = () => closePip();
        const onResize = () => {
          if (typeof window !== 'undefined' && (window.innerWidth < 100 || window.innerHeight < 100)) return;
          setOrbPos((prev) => (prev ? clampOrbPos(prev.left, prev.top) : prev));
        };
        if (typeof window !== 'undefined') {
          window.addEventListener('pagehide', onHostHide);
          window.addEventListener('resize', onResize);
        }
        return () => {
          unmountedRef.current = true;
          clearCollapse();
          if (typeof window !== 'undefined') {
            window.removeEventListener('pagehide', onHostHide);
            window.removeEventListener('resize', onResize);
          }
          closePip();
        };
      }, [closePip]);
      const updateNative = useCallback((value, { explicit = false } = {}) => {
        const wasReady = nativeReadyRef.current;
        if (value && typeof value.supported === 'boolean') nativeSupportedRef.current = value.supported;
        nativeReadyRef.current = value?.ready === true;
        setNativeReady(nativeReadyRef.current);
        if (wasReady && !nativeReadyRef.current) setExpanded(true);
        const nextErr = typeof value?.error === 'string' ? value.error : '';
        if (nextErr && (explicit || nextErr !== nativeErrorRef.current)) setPipNotice(nextErr);
        nativeErrorRef.current = nextErr;
      }, []);
      useEffect(() => {
        if (typeof window === 'undefined') return;
        let stopped = false, inFlight = false, timer = null;
        const refresh = async () => {
          if (inFlight || pipOpeningRef.current || pipWinRef.current) return;
          const revision = nativeRevision.current;
          inFlight = true;
          try {
            const value = await call(ctx, 'native_overlay', { action: 'status' });
            if (!stopped && revision === nativeRevision.current) {
              updateNative(value);
              if (value?.supported === false && timer) { clearInterval(timer); timer = null; }
            }
          } catch {} finally { inFlight = false; }
        };
        timer = setInterval(refresh, 1000);
        void refresh();
        return () => { stopped = true; if (timer) clearInterval(timer); };
      }, [ctx, updateNative]);
      async function returnNative() {
        const revision = ++nativeRevision.current;
        try {
          const value = await call(ctx, 'native_overlay', { action: 'return' });
          if (!unmountedRef.current && revision === nativeRevision.current) updateNative(value, { explicit: true });
        } catch { setPipNotice('无法收回桌面小窗，请稍后重试。'); }
      }
      const openPip = useCallback(async () => {
        setPipNotice('');
        if (nativeReadyRef.current) return;
        const tryNative = async () => {
          let nativeErr = '';
          try {
            const value = await call(ctx, 'native_overlay', { action: 'open', ...(padOpen && live?.id ? { padMeetingId: live.id } : {}) });
            if (unmountedRef.current) return true;
            updateNative(value, { explicit: true });
            if (value?.ready) return true;
            if (typeof value?.error === 'string') nativeErr = value.error;
          } catch {}
          return { failed: true, nativeErr };
        };
        if (nativeSupportedRef.current) {
          const nativeRes = await tryNative();
          if (nativeRes === true) return;
        }
        const fallback = async (blocked) => {
          const nativeRes = await tryNative();
          if (nativeRes === true) return;
          if (!unmountedRef.current && !nativeRes.nativeErr) setPipNotice(blocked ? '当前宿主环境拦截了桌面置顶小窗，已保持应用内悬浮控制。' : '当前宿主环境不支持桌面置顶小窗，已保持应用内悬浮控制。');
        };
        if (pipWinRef.current && !pipWinRef.current.closed) {
          try { pipWinRef.current.focus?.(); } catch {}
          return;
        }
        const portal = resolveCreatePortal();
        const pipApi = typeof window !== 'undefined' ? window.documentPictureInPicture : null;
        if (pipOpeningRef.current) return;
        pipOpeningRef.current = true;
        ++nativeRevision.current;
        let attemptedWindow;
        try {
          if (typeof portal !== 'function' || typeof pipApi?.requestWindow !== 'function') { await fallback(); return; }
          if (pipApi.window && !pipApi.window.closed) {
            try { pipApi.window.close(); } catch {}
          }
          const win = attemptedWindow = await pipApi.requestWindow({ width: 420, height: padOpen ? 460 : 120 });
          if (unmountedRef.current || !win || win.closed) {
            try { win?.close?.(); } catch {}
            return;
          }
          win.document.documentElement.lang = 'zh-CN';
          win.document.title = '会议助手 · 桌面置顶';
          const style = win.document.createElement('style');
          style.setAttribute('data-mw-pip-style', '');
          style.textContent = OVERLAY_CSS + '\n'
            + 'body{margin:0;background:transparent;overflow:hidden;}\n'
            + 'aside.mw-float.is-pip{position:static;right:auto;bottom:auto;width:100vw;height:100vh;max-width:none;padding:10px;align-items:center;justify-content:center;pointer-events:auto;overflow:auto;}\n'
            + 'aside.mw-float.is-pip .mw-bar,aside.mw-float.is-pip .mw-pad-float,aside.mw-float.is-pip .mw-orb-bubble{width:100%;max-width:none;position:static;flex:1;}\n'
            + 'aside.mw-float.is-pip .mw-pad-float{height:auto;max-height:none;}\n';
          win.document.head.appendChild(style);
          const onHide = () => {
            if (pipWinRef.current === win) {
              pipWinRef.current = null;
              setPipWin(null);
            }
          };
          win.addEventListener('pagehide', onHide, { once: true });
          pipWinRef.current = win;
          setPipWin(win);
        } catch {
          pipWinRef.current = null;
          setPipWin(null);
          try { attemptedWindow?.close?.(); } catch {}
          await fallback(true);
        } finally {
          pipOpeningRef.current = false;
        }
      }, [ctx, live?.id, padOpen, updateNative]);
      useEffect(() => {
        if (!live) return;
        const onKey = (event) => {
          if (event.altKey && (event.key === 'n' || event.key === 'N')) {
            event.preventDefault();
            recorder.setPadOpen(!recorder.getSnapshot().padOpen);
          }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [live, recorder]);
      const warning = recordingWarning(live) || resultWarning || detailWarn;
      const problem = actionError || pollError || warning;
      // A degraded peer track is a caution, not a failure: keep the orb in its recording
      // state and show the notice inside the bar instead of switching to the red "!".
      const fatal = Boolean(actionError || pollError || recordingFault(live));
      const phase = fatal ? 'error' : busy === 'start' || live?.status === 'starting' ? 'starting' : live?.status ?? 'idle';
      const status = phase === 'error' ? '录音异常' : phase === 'starting' ? '正在开始录音…' :
        STATUS[phase] ?? (ready ? '录音待命' : '正在读取录音状态…');
      const timing = live && recording(live.status) && h(Elapsed, { key: live.id, meeting: live, freeze: Boolean(pollError) });
      const hasNotes = rows(liveDetail?.notes).length > 0;
      const mode = padOpen && live ? 'pad' : expanded ? 'bar' : 'orb';
      const notices = [...new Set([actionError, pollError, warning, pipNotice].filter(Boolean))];
      const renderNotices = (extra = '', list = notices) => list.length ? h('div', { className: 'mw-bar-notice ' + extra + (fatal ? '' : ' is-warn'), role: 'alert' },
        list.map((notice) => h('div', { key: notice }, notice,
          ' ', notice === pipNotice && button('知道了', { onClick: () => setPipNotice('') })))) : null;
      function openMeeting(idOverride) {
        const id = idOverride ?? live?.id ?? lastId;
        if (id) recorder.requestOpen(id, idOverride ? 'summary' : live ? 'notes' : 'summary', false);
        recorder.dismissBubble();
        try { window.focus?.(); } catch {}
        ctx.layout.selectPanel(ID);
        fold(true);
      }
      function startOrbDrag(event) {
        if (event.button && event.button !== 0) return;
        const el = orb.current;
        if (!el || typeof el.getBoundingClientRect !== 'function') return;
        const rect = el.getBoundingClientRect();
        const sx = event.clientX, sy = event.clientY;
        const ox = sx - rect.left, oy = sy - rect.top;
        orbDraggedRef.current = false;
        let latestPos = null;
        const onMove = (ev) => {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 4) orbDraggedRef.current = true;
          if (!orbDraggedRef.current) return;
          latestPos = clampOrbPos(ev.clientX - ox, ev.clientY - oy);
          setOrbPos(latestPos);
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          if (latestPos) {
            try { if (typeof localStorage !== 'undefined') localStorage.setItem('mw.orbPos', JSON.stringify(latestPos)); } catch {}
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      }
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
          window.removeEventListener('pointercancel', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      }
      function startResize(mode, event) {
        event.preventDefault();
        event.stopPropagation();
        const el = padRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const sx = event.clientX, sy = event.clientY;
        const minW = 300, maxW = Math.min(580, window.innerWidth - 24);
        const minH = 240, maxH = Math.min(Math.round(window.innerHeight * 0.78), window.innerHeight - 24);
        const onMove = (ev) => {
          const dx = ev.clientX - sx, dy = ev.clientY - sy;
          let left = rect.left, top = rect.top, width = rect.width, height = rect.height;
          if (mode === 'se' || mode === 's') height = Math.max(minH, Math.min(maxH, Math.min(rect.height + dy, window.innerHeight - rect.top - 12)));
          if (mode === 'se') width = Math.max(minW, Math.min(maxW, Math.min(rect.width + dx, window.innerWidth - rect.left - 12)));
          if (mode === 'n') {
            const delta = Math.max(-(rect.top - 12), Math.min(rect.height - minH, dy));
            height = Math.min(maxH, rect.height - delta);
            top = rect.top + (rect.height - height);
          }
          if (mode === 'w') {
            const delta = Math.max(-(rect.left - 12), Math.min(rect.width - minW, dx));
            width = Math.min(maxW, rect.width - delta);
            left = rect.left + (rect.width - width);
          }
          setPadPos({ left, top });
          setPadSize({ width, height });
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      }
      const renderConfirmModal = () => confirmAction && h('div', { className: 'mw-modal-mask', role: 'dialog', 'aria-modal': 'true',
        'aria-label': confirmAction === 'start' ? '确认开始录音' : '确认结束录音' },
      h('div', { className: 'mw-modal-box' },
        h('strong', null, confirmAction === 'start' ? '开始会议录音' : '结束录音'),
        h('p', null, confirmAction === 'start'
          ? '将录制麦克风和系统声音（可能包含所有可听到的应用，不仅是会议）。请先取得与会者同意，并关闭不希望录入的声音。'
          : '结束录音并开始处理此次会议？'),
        confirmAction === 'start' && h('label', { className: 'mw-consent' },
          h('input', { type: 'checkbox', checked: rememberSkipStart, onChange: (e) => setRememberSkipStart(e.currentTarget.checked) }),
          '下次不再提示'),
        h('div', { className: 'mw-modal-actions' },
          button(confirmAction === 'start' ? '取消' : '继续录音', { onClick: () => recorder.cancelConfirm() }),
          button(confirmAction === 'start' ? '确定开始录音' : '结束录音', {
            className: confirmAction === 'start' ? 'mw-primary' : 'mw-danger',
            onClick: () => {
              if (confirmAction === 'start' && rememberSkipStart) {
                try { localStorage.setItem('mw.skipStartConfirm', '1'); } catch {}
              }
              recorder.confirmPending();
            },
          }))));

      // One round icon button; its label lives in the tooltip and the accessible name.
      const iconButton = (name, label, props = {}) => {
        const origClick = props.onClick;
        return h('button', {
          type: 'button',
          className: 'mw-orb-btn',
          title: label,
          'aria-label': label,
          ...props,
          onClick: origClick ? (event) => {
            if (event.detail > 0 && typeof event.currentTarget?.blur === 'function') event.currentTarget.blur();
            origClick(event);
          } : undefined,
        },
        h(Icon, { name, size: 14 }));
      };
      const stopWaiting = Boolean(busy === 'stop' || live?.status === 'stopping' || state.queuedAction === 'stop');
      const pauseButton = (key) => iconButton(live?.status === 'paused' ? 'play' : 'pause', live?.status === 'paused' ? '继续录音' : '暂停录音', { key,
        disabled: Boolean(busy || pollError || recordingFault(live)),
        onClick: () => recorder.act(live.status === 'paused' ? 'resume' : 'pause') });
      const stopButton = (key) => iconButton('stop', '结束录音', { key, className: 'mw-orb-btn mw-stop', disabled: stopWaiting,
        onClick: () => recorder.act('stop') });

      const renderNotepad = (isPip = false) => padOpen && live && h('section', { ref: isPip ? undefined : padRef,
        className: 'mw-pad-float' + (!isPip && padPos ? ' is-detached' : ''), 'aria-label': '会中速记',
        style: isPip ? undefined : { ...(padPos ? { left: padPos.left + 'px', top: padPos.top + 'px', right: 'auto', bottom: 'auto' } : {}),
          ...(padSize ? { width: padSize.width + 'px', height: padSize.height + 'px' } : {}) } },
      !isPip && ['n', 's', 'w', 'se'].map((dir) => h('div', { key: dir, className: 'mw-pad-resize mw-pad-resize-' + dir, 'data-resize': dir,
        onPointerDown: (ev) => startResize(dir, ev) })),
      h('div', { className: 'mw-pad-head', onPointerDown: isPip ? undefined : startDrag },
        h('div', { className: 'mw-pad-title' },
          h('span', { className: 'mw-orb-dot', 'aria-hidden': true }),
          timing,
          h(DualTelemetry, { meeting: live, compact: true })),
        h('div', { className: 'mw-pad-head-actions' },
          canPauseResume(live.status) && pauseButton('pause'),
          canStop(live.status) && stopButton('stop'),
          isPip && button('收回', { onClick: closePip }),
          iconButton('collapse', isPip ? '收起速记' : '收回到悬浮控制条', {
            onClick: () => { recorder.setPadOpen(false); if (!isPip) unfold(); } }))),
      renderNotices('', [...new Set([...notices, noteError].filter(Boolean))]),
      h(Notes, { key: live.id, draftKey: live.id, notes: rows(liveDetail?.notes), busy: Boolean(busy), emptyText: '随手记下要点，点击内容可直接修改',
        footerHint: isPip ? 'Enter 保存' : 'Enter 保存 · Alt+N 显隐', submit: (value, noteId) => recorder.saveLiveNote(value, noteId) }));

      // The bar: one row of state plus icon buttons. A notice becomes a second row of the same
      // container instead of a separate box that never lines up with it.
      const renderBar = (isPip = false) => {
        const controls = [];
        if (!live) {
          if (busy === 'start' || state.queuedAction === 'start') controls.push(h('span', { key: 'wait', className: 'mw-bar-label', role: 'status' }, '正在开始…'));
          else controls.push(h('button', { key: 'start', type: 'button', className: 'mw-orb-primary',
            disabled: Boolean(busy || !ready || pollError), onClick: () => recorder.act('start') }, h(Icon, { name: 'mic', size: 14 }), '开始录音'));
        } else if (live.status !== 'starting') {
          if (canPauseResume(live.status)) controls.push(pauseButton('pause'));
          if (canStop(live.status)) controls.push(stopButton('stop'));
          if (recording(live.status)) controls.push(iconButton('note', '记速记（Alt+N）', {
            key: 'note', 'aria-pressed': padOpen, onClick: () => recorder.setPadOpen(!padOpen) }));
          controls.push(iconButton('open', '打开会议', { key: 'open', onClick: () => openMeeting() }));
        }
        if (!isPip) {
          controls.push(iconButton('pin', '钉到电脑桌面，始终置顶', { key: 'pin', onClick: openPip }));
          controls.push(iconButton('collapse', '收起', { key: 'collapse', onClick: () => fold(true) }));
        }
        const showState = Boolean(live && recording(live.status));
        const showLabel = !live && !(ready && !pollError);
        return h('section', { id: isPip ? undefined : panelId,
          className: 'mw-bar' + (isPip ? ' is-pip' : '') + (notices.length ? ' has-notice' : ''),
          hidden: !isPip && mode !== 'bar', 'aria-label': '录音操作' },
        h('div', { className: 'mw-bar-row' },
          showState && h('span', { className: 'mw-bar-status', role: 'status' },
            h('span', { className: 'mw-orb-dot', 'aria-hidden': true }), timing, h(DualTelemetry, { meeting: live })),
          showLabel && h('strong', { className: 'mw-bar-label', role: 'status' }, status),
          h('span', { className: 'mw-bar-sep', 'aria-hidden': true }),
          confirming && h('small', { className: 'mw-muted', role: 'status' }, '已提交，正在确认…'),
          controls),
        renderNotices());
      };

      const renderBubbles = () => [
        readyBubble && h('div', { key: 'ready', className: 'mw-orb-bubble', role: 'status' },
          h('div', { className: 'mw-bubble-head' },
            h('span', { className: 'mw-bubble-dot is-ready', 'aria-hidden': true }),
            h('span', { className: 'mw-bubble-title' }, '纪要已生成：' + readyBubble.title),
            h('button', { type: 'button', className: 'mw-ico-btn', 'aria-label': '关闭提醒', onClick: () => recorder.dismissBubble() },
              h(Icon, { name: 'close', size: 12 }))),
          h('div', { className: 'mw-bubble-foot' },
            button('查看纪要', { className: 'mw-accent', onClick: () => openMeeting(readyBubble.id) }))),
        // Teams hint is advisory only: the primary action still opens the standard consent modal.
        !readyBubble && teamsPrompt && !live && h('div', {
          key: 'teams', className: 'mw-orb-bubble mw-orb-bubble-teams', role: 'status', 'data-teams-prompt': teamsPrompt.callId },
        h('div', { className: 'mw-bubble-head' },
          h('span', { className: 'mw-bubble-dot', 'aria-hidden': true }),
          h('span', { className: 'mw-bubble-title' }, '检测到 Teams 正在开会'),
          h('button', { type: 'button', className: 'mw-ico-btn', 'aria-label': '关闭提醒', onClick: () => recorder.dismissTeams('call') },
            h(Icon, { name: 'close', size: 12 }))),
        h('div', { className: 'mw-bubble-foot' },
          button('开启双轨录音', { className: 'mw-accent', 'data-teams-action': 'start', onClick: () => recorder.startFromTeams() }),
          button('忽略', { className: 'mw-ghost', 'data-teams-action': 'ignore', onClick: () => recorder.dismissTeams('call') }),
          button('30 分钟内不提醒', { className: 'mw-ghost', 'data-teams-action': 'snooze', onClick: () => recorder.dismissTeams('snooze_30m') }))),
      ];

      const isOrbLeft = Boolean(!pipActive && orbPos && typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && orbPos.left < window.innerWidth / 2);
      const anchorStyle = !pipActive && orbPos ? (() => {
        const w = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
        const hgt = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800;
        const isLeft = orbPos.left < w / 2;
        const isTop = orbPos.top < hgt / 2;
        return {
          maxWidth: Math.max(240, isLeft ? w - orbPos.left - 12 : orbPos.left + 52 - 12) + 'px',
          ...(isLeft ? { left: orbPos.left + 'px', right: 'auto', alignItems: 'flex-start' }
            : { right: Math.max(12, w - orbPos.left - 52) + 'px', left: 'auto', alignItems: 'flex-end' }),
          ...(isTop ? { top: orbPos.top + 'px', bottom: 'auto' }
            : { bottom: Math.max(12, hgt - orbPos.top - 52) + 'px', top: 'auto' }),
        };
      })() : undefined;
      const pipSurface = pipActive ? portal(
        h('aside', { className: 'mw-float is-pip', 'data-meeting-recording-overlay': 'pip', 'data-status': phase,
          'aria-label': '桌面置顶录音控制',
          onKeyDown: (event) => {
            if (event.key === 'Escape' && confirmAction) { event.stopPropagation(); recorder.cancelConfirm(); }
          } },
        renderConfirmModal(),
        padOpen && live ? renderNotepad(true) : renderBar(true),
        !padOpen && renderBubbles()),
        pipWin.document.body,
      ) : null;

      const timer = Boolean(live && live.status !== 'starting' && recording(live.status));
      // Orb → timer pill → error disc, mirroring the native desktop capsule.
      const orbKind = fatal ? 'is-error' : timer ? 'is-timer ' + (live.status === 'recording' ? 'is-live' : live.status === 'paused' ? 'is-paused' : 'is-busy') : 'is-idle';
      return h('aside', { className: 'mw-float', 'data-meeting-recording-overlay': '', 'data-status': phase, 'data-mode': mode,
        style: anchorStyle,
        'aria-label': '应用内录音控制', onKeyDown: (event) => {
          if (event.key === 'Escape' && confirmAction) { event.stopPropagation(); recorder.cancelConfirm(); }
          else if (event.key === 'Escape' && expanded) { event.stopPropagation(); fold(true); }
        } },
      h('style', null, OVERLAY_CSS),
      pipSurface,
      // While a desktop window carries the controls the in-app surface keeps only the dialogs,
      // so the same recording is never shown by two floating controls at once.
      pipActive || nativeReady ? [
        !pipActive && renderConfirmModal(),
      ]
        : [
          renderConfirmModal(),
          mode === 'pad' && renderNotepad(false),
          h('div', { key: 'dock', ref: dock, className: 'mw-orb-dock', style: isOrbLeft ? { flexDirection: 'row-reverse', justifyContent: 'flex-start' } : undefined,
            onPointerEnter: () => { hoveredRef.current = true; clearCollapse(); },
            onPointerLeave: () => { hoveredRef.current = false; if (expanded && !padOpen && !pipActive && !confirmAction) scheduleCollapse(); } },
            mode === 'orb' && renderBubbles(),
            renderBar(false),
            mode === 'orb' && h('button', { type: 'button', ref: orb,
              className: 'mw-orb ' + orbKind,
              'aria-expanded': expanded, 'aria-controls': panelId,
              'aria-label': status + ' · 展开录音控制', title: problem || status,
              onPointerDown: startOrbDrag,
              onClick: () => { if (orbDraggedRef.current) { orbDraggedRef.current = false; return; } unfold(); } },
            fatal ? h('strong', { 'aria-hidden': true }, '!') : timer
              ? [h('span', { key: 'dot', className: 'mw-orb-dot', 'aria-hidden': true }), h('span', { key: 'time', className: 'mw-orb-time' }, timing)]
              : h(MeetingIcon, { size: 20 }),
            noticeKey
              ? h('span', { key: 'badge', className: 'mw-orb-badge' + (fatal ? '' : ' is-warn'), title: noticeKey, 'aria-hidden': true })
              : hasNotes && h('span', { key: 'notes', className: 'mw-orb-note-dot', title: '已有会中速记', 'aria-hidden': true }))),
        ]);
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
      const [notice, setNotice] = useState(null);
      const [busy, setBusy] = useState('');
      const [settingsOpen, setSettingsOpen] = useState(false);
      const [config, setConfig] = useState(null);
      const [speech, setSpeech] = useState(null);
      const [speechError, setSpeechError] = useState('');
      const [teamsStatus, setTeamsStatus] = useState(null);
      const [importPct, setImportPct] = useState(null);
      const [preview, setPreview] = useState(false);
      const [regenOpen, setRegenOpen] = useState(false);
      const [moreOpen, setMoreOpen] = useState(false);
      const [optimisticApproved, setOptimisticApproved] = useState(null);
      const savedSettingsRef = useRef('');
      const regenRef = useRef(null);
      const moreRef = useRef(null);
      const noticeTimerRef = useRef(null);
      const reviewQueueRef = useRef(new Map());
      const reviewInFlightRef = useRef(null);
      const reviewFlushPromiseRef = useRef(null);
      const reviewFailedRef = useRef(new Map());
      usePopoverDismiss(regenOpen, regenRef, useCallback(() => setRegenOpen(false), []));
      usePopoverDismiss(moreOpen, moreRef, useCallback(() => setMoreOpen(false), []));
      const [, refreshFallback] = useState(0);
      const current = detail?.id === selected ? detail : history?.find((item) => item.id === selected);
      const selectedRef = useRef(selected);
      selectedRef.current = selected;
      const currentRef = useRef(current);
      currentRef.current = current;
      const artifact = current?.artifact;
      const live = recording(recordingState.live?.status) ? recordingState.live : null;
      const detailId = live && live.id !== selected ? live.id : null;
      const [padDetail, setPadDetail] = useState(null);

      const clearNotice = useCallback(() => {
        clearTimeout(noticeTimerRef.current);
        setNotice(null);
      }, []);
      const showNotice = useCallback((msg, tone = 'info') => {
        clearTimeout(noticeTimerRef.current);
        if (!msg) { setNotice(null); return; }
        setNotice({ text: msg, tone });
        if (tone !== 'error') {
          noticeTimerRef.current = setTimeout(() => setNotice(null), 3200);
        }
      }, []);

      const rpc = useCallback((endpoint, body = {}, signal) => call(ctx, endpoint, body, signal), [ctx]);
      const pass = useCallback(async (id, signal) => {
        const epoch = generation.current;
        const list = await rpc('list', {}, signal);
        if (!Array.isArray(list)) throw new Error('会议历史返回了无效数据。');
        if (signal?.aborted || epoch !== generation.current) return;
        list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        setHistory(list);
        if (id === null) setSelected((previous) => previous ?? list[0]?.id ?? null);
      }, [rpc]);

      const lifeController = useRef(null);
      useEffect(() => {
        const controller = new AbortController();
        lifeController.current = controller;
        return () => {
          clearTimeout(noticeTimerRef.current);
          controller.abort();
          active.current?.abort();
        };
      }, []);
      useEffect(() => {
        if (config) return;
        const controller = new AbortController();
        rpc('settings', {}, controller.signal).then((next) => { if (!controller.signal.aborted) setConfig(next); }).catch(() => {});
        return () => controller.abort();
      }, [config, rpc]);
      useEffect(() => {
        const controller = new AbortController();
        let timeout;
        let pollFailed = false;
        async function poll() {
          if (!active.current) {
            try {
              await pass(selected, controller.signal);
              if (pollFailed) pollFailed = false;
            } catch (error) {
              if (!controller.signal.aborted && !pollFailed) {
                pollFailed = true;
              }
            }
          }
          if (!controller.signal.aborted) timeout = setTimeout(poll, pollFailed ? 6000 : 2500);
        }
        poll();
        return () => { controller.abort(); clearTimeout(timeout); };
      }, [selected, pass, showNotice, clearNotice]);

      const listedStatus = history?.find((item) => item.id === selected)?.status;
      useEffect(() => {
        if (selected === null) return;
        const controller = new AbortController();
        let timeout;
        async function poll() {
          if (!active.current && !reviewQueueRef.current.has(selected) && reviewInFlightRef.current?.id !== selected) {
            const epoch = generation.current;
            try {
              const value = await rpc('get', { id: selected }, controller.signal);
              if (!controller.signal.aborted && epoch === generation.current && !reviewQueueRef.current.has(selected) && reviewInFlightRef.current?.id !== selected) {
                setDetail(value);
                setDetailError('');
              }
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
        setSpeechError('');
        rpc('settings', {}, controller.signal).then((value) => {
          if (!controller.signal.aborted) {
            setConfig(value);
            savedSettingsRef.current = JSON.stringify(value?.settings ?? {});
          }
        }).catch((error) => { if (!controller.signal.aborted) showNotice(message(error), 'error'); });
        rpc('status', {}, controller.signal).then((value) => {
          if (!controller.signal.aborted) { setSpeech(value); setSpeechError(''); }
        }).catch((error) => {
          if (!controller.signal.aborted) setSpeechError('无法读取本机转写状态：' + message(error));
        });
        rpc('teams_status', {}, controller.signal).then((value) => {
          if (!controller.signal.aborted) setTeamsStatus(value);
        }).catch(() => {});
        return () => controller.abort();
      }, [rpc, settingsOpen]);

      useEffect(() => {
        if (!preview || typeof document === 'undefined') return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') { event.stopPropagation(); setPreview(false); }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [preview]);

      function select(id, nextTab = 'summary') {
        if (id !== selected) {
          setDetail(null);
          setDetailError('');
          const queued = reviewQueueRef.current.get(id) || (reviewInFlightRef.current?.id === id ? reviewInFlightRef.current : null);
          setOptimisticApproved(queued ? { id, version: queued.version, items: queued.items } : null);
        }
        setSelected(id);
        setTab(nextTab);
        setSplit(false);
        setSeek(null);
        setPreview(false);
        setMoreOpen(false);
        setRegenOpen(false);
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
        clearNotice();
        try { return await work(controller.signal); }
        catch (error) { if (!controller.signal.aborted) showNotice(message(error), 'error'); }
        finally {
          if (active.current === controller) active.current = null;
          if (!controller.signal.aborted) setBusy('');
        }
      }

      async function refresh(id, signal) {
        // Refresh the list and detail after mutations; polling resumes even if either read fails.
        const results = await Promise.allSettled([pass(id, signal), rpc('get', { id }, signal)]);
        signal?.throwIfAborted?.();
        if (results[1].status === 'fulfilled') { setDetail(results[1].value); setDetailError(''); }
        for (const result of results) if (result.status === 'rejected') throw result.reason;
      }

      function importMeeting(event) {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file) return;
        run('import', async (signal) => {
          if (!file.size) throw new Error('文件为空。');
          setImportPct(0);
          let result;
          try {
            if (typeof XMLHttpRequest === 'function') {
              result = await new Promise((resolveReq, rejectReq) => {
                const xhr = new XMLHttpRequest();
                xhr.open('POST', 'api/meeting-workspace/import', true);
                xhr.withCredentials = true;
                xhr.setRequestHeader('content-type', 'application/octet-stream');
                xhr.setRequestHeader('x-meeting-name', encodeURIComponent(file.name));
                xhr.upload.onprogress = (ev) => {
                  if (ev.lengthComputable && ev.total > 0) setImportPct(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
                };
                xhr.onload = () => {
                  let parsed = null;
                  try { parsed = JSON.parse(xhr.responseText || 'null'); } catch {}
                  if (xhr.status >= 200 && xhr.status < 300 && parsed?.id) resolveReq(parsed);
                  else rejectReq(new Error(parsed?.message || '导入失败（HTTP ' + xhr.status + '）。'));
                };
                xhr.onerror = () => rejectReq(new Error('导入上传网络失败。'));
                xhr.onabort = () => rejectReq(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                if (signal) {
                  if (signal.aborted) { xhr.abort(); return; }
                  signal.addEventListener('abort', () => xhr.abort(), { once: true });
                }
                xhr.send(file);
              });
            } else {
              const response = await fetch('api/meeting-workspace/import', { method: 'POST', credentials: 'same-origin',
                headers: { 'content-type': 'application/octet-stream', 'x-meeting-name': encodeURIComponent(file.name) },
                body: file, signal });
              result = await response.json().catch(() => null);
              if (!response.ok || !result?.id) throw new Error(result?.message || '导入失败（HTTP ' + response.status + '）。');
            }
          } finally {
            setImportPct(null);
          }
          signal.throwIfAborted();
          setQuery(''); setRange('all'); select(result.id);
          await refresh(result.id, signal);
        });
      }

      function record(action) {
        // Recording actions are serialized inside the recorder store, which owns busy/error
        // state. Routing them through run() dropped the click entirely whenever another
        // read was still in flight (for example right after switching pages).
        clearNotice();
        return Promise.resolve(recorder.act(action)).then(async (res) => {
          const id = typeof res === 'string' ? res : res?.id;
          if (!id) return res;
          if (action === 'start' || action === 'stop') {
            setQuery(''); setRange('all'); select(id, action === 'start' ? 'notes' : 'summary');
          }
          await refresh(id, lifeController.current?.signal);
          return res;
        }).catch((error) => { showNotice(message(error), 'error'); });
      }

      function saveNote(id, value, noteId, ts) {
        return run('note', async (signal) => {
          const updated = await rpc('note', { id, text: value, ...(noteId ? { noteId } : {}), ...(typeof ts === 'string' && ts.trim() ? { ts: ts.trim() } : {}) }, signal);
          signal.throwIfAborted();
          const next = Array.isArray(updated?.notes) ? updated : await rpc('get', { id }, signal);
          signal.throwIfAborted();
          const set = id === selected ? setDetail : setPadDetail;
          set((previous) => ({ ...previous, ...next, id }));
          return true;
        });
      }

      function retry(opts = {}) {
        const payload = { id: selected };
        if (opts && typeof opts.templateId === 'string') {
          payload.templateId = opts.templateId;
          payload.templateName = opts.templateName ?? '';
          payload.templateSource = opts.templateSource ?? 'manual';
        }
        if (opts && opts.retranscribe === true) payload.retranscribe = true;
        else if (currentRef.current?.status === 'ready') payload.regenerate = true;
        setRegenOpen(false);
        run('retry', async (signal) => {
          const result = await rpc('retry', payload, signal);
          signal.throwIfAborted();
          const id = result?.id ?? selected;
          if (id !== selected) select(id);
          await refresh(id, signal);
        });
      }

      function updateActionField(index, field, value) {
        run('field', async (signal) => {
          const updated = await rpc('action_field', { id: selected, index, field, value }, signal);
          signal.throwIfAborted();
          setDetail(updated);
          showNotice(field === 'owner' ? '已更新行动项负责人。' : '已更新行动项截止日期。', 'success');
        });
      }

      function updateSpeakerMap(speaker, mapped) {
        run('speaker', async (signal) => {
          const updated = await rpc('speaker_map', { id: selected, speaker, mapped }, signal);
          signal.throwIfAborted();
          setDetail(updated);
          showNotice(mapped ? `已将 ${speaker} 备注为 ${mapped}（原文只读未改）。` : `已恢复 ${speaker}。`, 'success');
        });
      }

      const effectiveApproved = useMemo(() => (
        optimisticApproved && optimisticApproved.id === selected && optimisticApproved.version === current?.version
          ? optimisticApproved.items
          : rows(current?.approved)
      ), [optimisticApproved, selected, current?.version, current?.approved]);

      function flushReviews() {
        if (reviewFlushPromiseRef.current) return reviewFlushPromiseRef.current;
        const runFlush = (async () => {
          try {
            while (reviewQueueRef.current.size > 0 && !lifeController.current?.signal?.aborted) {
              const first = reviewQueueRef.current.entries().next();
              if (first.done) break;
              const [targetId, nextTarget] = first.value;
              reviewQueueRef.current.delete(targetId);
              reviewInFlightRef.current = nextTarget;
              try {
                const updated = await rpc('review', {
                  id: nextTarget.id, version: nextTarget.version, approved: nextTarget.items,
                }, lifeController.current?.signal);
                if (lifeController.current?.signal?.aborted) return;
                if (!reviewQueueRef.current.has(nextTarget.id)) {
                  reviewFailedRef.current.delete(nextTarget.id);
                  if (
                    nextTarget.id === selectedRef.current &&
                    currentRef.current?.status === 'ready' &&
                    currentRef.current?.version === nextTarget.version
                  ) {
                    setDetail(updated);
                    setOptimisticApproved((prev) => (prev && prev.id === nextTarget.id && prev.version === nextTarget.version ? null : prev));
                  }
                  if (fallback.current?.id === nextTarget.id) fallback.current = null;
                }
              } catch (error) {
                if (!lifeController.current?.signal?.aborted) {
                  if (!reviewQueueRef.current.has(nextTarget.id)) {
                    reviewFailedRef.current.set(nextTarget.id, message(error));
                    setOptimisticApproved((prev) => (prev && prev.id === nextTarget.id && prev.version === nextTarget.version ? null : prev));
                  }
                  showNotice(message(error), 'error');
                }
              } finally {
                if (reviewInFlightRef.current === nextTarget) reviewInFlightRef.current = null;
              }
            }
          } finally {
            reviewFlushPromiseRef.current = null;
            if (reviewQueueRef.current.size > 0 && !lifeController.current?.signal?.aborted) flushReviews();
          }
        })();
        reviewFlushPromiseRef.current = runFlush;
        return runFlush;
      }

      function commitApproved(nextList) {
        if (!current || current.version == null || current.status !== 'ready') return;
        const deduped = [...new Set(nextList)];
        generation.current += 1;
        reviewFailedRef.current.delete(selected);
        const entry = { id: selected, version: current.version, items: deduped };
        setOptimisticApproved(entry);
        reviewQueueRef.current.set(selected, entry);
        flushReviews();
      }

      function mark(itemId) {
        const approved = new Set(effectiveApproved);
        if (approved.has(itemId)) approved.delete(itemId); else approved.add(itemId);
        commitApproved([...approved]);
      }

      function handoff() {
        const targetId = selected;
        const targetVersion = current?.version;
        run('handoff', async (signal) => {
          if (reviewQueueRef.current.has(targetId) || reviewInFlightRef.current?.id === targetId) {
            await reviewFlushPromiseRef.current;
            signal.throwIfAborted();
          }
          const reviewErr = reviewFailedRef.current.get(targetId);
          if (reviewErr) throw new Error('审核保存失败，请重试：' + reviewErr);
          const { prompt } = await rpc('handoff', { id: targetId, version: targetVersion }, signal);
          signal.throwIfAborted();
          if (!text(prompt).trim()) throw new Error('未返回可继续对话的草稿。');
          const draft = { id: targetId, prompt };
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
        navigator.clipboard?.writeText(value).then(() => showNotice(label, 'success'), () => showNotice('无法访问剪贴板，请选中文本后手动复制。', 'error'))
          ?? showNotice('无法访问剪贴板，请选中文本后手动复制。', 'error');
      }

      async function copyRich(targetArtifact) {
        const { html, plain } = buildCleanOutputs(targetArtifact);
        try {
          if (navigator.clipboard && window.ClipboardItem) {
            const item = new ClipboardItem({
              'text/html': new Blob([html], { type: 'text/html' }),
              'text/plain': new Blob([plain], { type: 'text/plain' }),
            });
            await navigator.clipboard.write([item]);
            showNotice('已复制富文本纪要（无时间戳）。', 'success');
            return;
          }
          if (navigator.clipboard) {
            await navigator.clipboard.writeText(plain);
            showNotice('已复制纯净文本纪要（无时间戳）。', 'success');
            return;
          }
        } catch {}
        copy(plain, '已复制纯净文本纪要（无时间戳）。');
      }

      function showSettings() { clearNotice(); setConfig(null); setSettingsOpen(true); }
      const closeSettings = () => {
        testAbortRef.current?.abort();
        if (savedSettingsRef.current) {
          try {
            const restored = JSON.parse(savedSettingsRef.current);
            setConfig((prev) => (prev ? { ...prev, settings: restored } : prev));
          } catch {}
        }
        setSettingsOpen(false);
        clearNotice();
      };
      const saveSettings = (overrideSettings, opts = {}) => run('settings', async (signal) => {
        if (opts?.partial && overrideSettings) {
          const next = await rpc('settings', { settings: overrideSettings }, signal);
          signal.throwIfAborted();
          setConfig((prev) => {
            const draft = prev?.settings ? { ...prev.settings, ...overrideSettings } : next.settings;
            const prevSaved = savedSettingsRef.current ? JSON.parse(savedSettingsRef.current) : next.settings;
            savedSettingsRef.current = JSON.stringify({ ...prevSaved, ...overrideSettings });
            return { ...next, settings: draft };
          });
          return;
        }
        const s = overrideSettings ?? config.settings;
        const payload = {
          asrProvider: s.asrProvider,
          allowAudioUpload: s.asrProvider === 'external-api' ? true : Boolean(s.allowAudioUpload),
          allowTranscriptUpload: s.allowTranscriptUpload,
          externalAsrBaseUrl: text(s.externalAsrBaseUrl),
          externalAsrApiKey: text(s.externalAsrApiKey),
          externalAsrModel: text(s.externalAsrModel),
          externalAsrProtocol: text(s.externalAsrProtocol) || 'auto',
          summaryProvider: s.summaryProvider,
          summaryModel: s.summaryModel,
          keyPeople: rows(s.keyPeople),
          glossaryText: text(s.glossaryText),
          templates: rows(s.templates),
          teamsReminder: Boolean(s.teamsReminder),
          micDeviceId: text(s.micDeviceId),
          systemDeviceId: text(s.systemDeviceId),
          // The device page offers "自动" or a pinned device only, so saving always stores the
          // policy that follows every playback output; older communication/process choices are retired.
          systemCapturePolicy: 'default',
        };
        const next = await rpc('settings', { settings: payload }, signal);
        signal.throwIfAborted();
        savedSettingsRef.current = JSON.stringify(next?.settings ?? {});
        setConfig(next);
        rpc('teams_status', {}, signal).then((st) => {
          if (!signal.aborted) setTeamsStatus(st);
        }).catch(() => {});
      });
      // Stable identities: the settings panel re-renders on every 2.5s poll; an inline
      // closure here would change each render and retrigger the device-inventory effect in a loop.
      const listAudioDevices = useCallback(() => rpc('audio_devices', {}, lifeController.current?.signal), [rpc]);
      // Device test carries its own abort scope: closing the settings panel or pressing
      // 停止测试 cancels the probe, so an abandoned capture never latches 测试中…
      const testAbortRef = useRef(null);
      const testAudioDevices = useCallback((draft) => {
        testAbortRef.current?.abort();
        const scope = new AbortController();
        testAbortRef.current = scope;
        const life = lifeController.current?.signal;
        if (life) {
          if (life.aborted) scope.abort();
          else life.addEventListener('abort', () => scope.abort(), { once: true });
        }
        // The 4 s window covers the 1.8 s chime with settle time on both sides; without the
        // tone the system meter would report silence for audio the user can plainly hear.
        return rpc('audio_test', {
          micDeviceId: text(draft?.micDeviceId),
          systemDeviceId: text(draft?.systemDeviceId),
          systemCapturePolicy: 'default',
          durationMs: 4000,
          playTestTone: draft?.playTestTone === true,
          ...(draft?.track ? { track: draft.track } : {}),
        }, scope.signal).finally(() => { if (testAbortRef.current === scope) testAbortRef.current = null; });
      }, [rpc]);
      const cancelAudioTest = useCallback(() => { testAbortRef.current?.abort(); testAbortRef.current = null; }, []);
      const testExternalAsr = (draft) => rpc('test_external_asr', {
        externalAsrBaseUrl: text(draft?.externalAsrBaseUrl),
        externalAsrApiKey: text(draft?.externalAsrApiKey),
        externalAsrModel: text(draft?.externalAsrModel),
        externalAsrProtocol: text(draft?.externalAsrProtocol) || 'auto',
      }, lifeController.current?.signal);
      const prepareSeqRef = useRef(0);
      const speechRef = useRef(null);
      speechRef.current = speech;
      const prepare = (opts = {}) => run('prepare', async (signal) => {
        const seq = ++prepareSeqRef.current;
        const payload = {};
        if (typeof opts?.mirrorUrl === 'string' && opts.mirrorUrl.trim()) payload.mirrorUrl = opts.mirrorUrl.trim();
        if (typeof opts?.localPath === 'string' && opts.localPath.trim()) payload.localPath = opts.localPath.trim();
        let value;
        try {
          value = await rpc('prepare', payload, signal);
        } catch (error) {
          if (!signal.aborted) setSpeechError('本机转写模型准备失败：' + message(error));
          throw error;
        }
        signal.throwIfAborted(); setSpeech(value);
        if (['ready', 'standby'].includes(value.phase)) {
          setSpeechError('');
        } else if (['preparing', 'downloading', 'extracting'].includes(value.phase)
          || (value.started && !['failed', 'cancelled', 'unavailable', 'unprepared'].includes(value.phase))) {
          setSpeechError('');
        } else {
          const detail = SPEECH_REASON_LABELS[value.reason] || SPEECH_PHASE_LABELS[value.phase] || value.reason || value.phase || '准备未完成';
          if (prepareSeqRef.current === seq) {
            setSpeechError('本机转写模型准备未就绪：' + detail);
          }
        }
      });
      const cancelPrepare = async () => {
        prepareSeqRef.current++;
        try {
          const value = await rpc('cancel_prepare', {});
          setSpeech(value);
          setSpeechError('');
        } catch (error) {
          showNotice(message(error), 'error');
        }
      };

      useEffect(() => {
        if (!settingsOpen) return;
        const controller = new AbortController();
        let timeout;
        async function poll() {
          const seqAtStart = prepareSeqRef.current;
          try {
            const prevPhase = speechRef.current?.phase;
            const value = await rpc('status', {}, controller.signal);
            if (!controller.signal.aborted && prepareSeqRef.current === seqAtStart) {
              setSpeech(value);
              if (['ready', 'standby', 'preparing', 'downloading', 'extracting'].includes(value?.phase)) setSpeechError('');
              else if (['downloading', 'extracting'].includes(prevPhase) && value?.phase === 'failed') {
                const detail = SPEECH_REASON_LABELS[value.reason] || value.reason || '准备失败';
                setSpeechError('本机转写模型下载失败：' + detail);
              }
            }
          } catch (error) {
            if (!controller.signal.aborted) setSpeechError('本机转写状态轮询失败：' + message(error));
          }
          if (!controller.signal.aborted) {
            const active = ['preparing', 'downloading', 'extracting'].includes(speechRef.current?.phase);
            timeout = setTimeout(poll, active ? 450 : 2500);
          }
        }
        const initialActive = ['preparing', 'downloading', 'extracting'].includes(speechRef.current?.phase);
        timeout = setTimeout(poll, initialActive ? 450 : 2500);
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
      const approvedCount = effectiveApproved.length;
      const hasSource = Boolean(current?.transcript || current?.tracks?.length);
      const keyPeople = resolvedPeople(config?.settings);
      const templateList = resolvedTemplates(config?.settings);
      const playback = () => h(Playback, { key: selected, transcript: current.transcript, tracks: current.tracks, seek, onSeek: setSeek,
        userSpeakerMap: current.userSpeakerMap, keyPeople, onMapSpeaker: updateSpeakerMap });
      const recordDetail = !live ? null : { ...(padDetail?.id === live.id ? padDetail : {}),
        ...(live.id === selected ? current : {}), ...live };
      const renderRecordControls = () => h(RecordControls, { state: recordingState, onAction: record, disabled: Boolean(busy) });
      const minutes = () => h(Minutes, { key: selected, artifact, version: current.version, approved: effectiveApproved, locked: !!busy || !canHandoff, mark, onToggleAll: commitApproved,
        keyPeople, onUpdateField: updateActionField,
        evidence: (event, stamp, source) => source === 'user_note' ? changeTab('notes') : target(event, stamp) });

      const dirtySettings = Boolean(settingsOpen && config?.settings && savedSettingsRef.current && JSON.stringify(config.settings) !== savedSettingsRef.current);
      const isPreparingSpeech = ['preparing', 'downloading', 'extracting'].includes(speech?.phase);
      const closeMore = () => setMoreOpen(false);
      const noteCount = rows(current?.notes).length;
      const hasUnsyncedNotes = notesDifferFromArtifact(current?.notes, artifact);
      return h('div', { className: 'mw-root', 'data-meeting-workspace': '' }, h('style', null, CSS),
        settingsOpen ? h(Settings, { config, setConfig, close: closeSettings, save: saveSettings, prepare, cancelPrepare, speech, speechError, isPreparingSpeech, teamsStatus, testExternalAsr, listAudioDevices, testAudioDevices, cancelAudioTest, recordingActive: Boolean(live), dirty: dirtySettings, busy, notice, onDismissNotice: clearNotice, onLocalNotice: showNotice }) :
          h('div', { className: 'mw-shell' },
            h('aside', { className: 'mw-rail', 'aria-label': '会议历史' },
              h('div', { className: 'mw-rail-head' },
                h('div', { className: 'mw-row' }, h('h2', null, TITLE), h('div', { className: 'mw-actions' },
                  h('button', { type: 'button', className: 'mw-import-btn', disabled: !!busy, onClick: () => input.current?.click(),
                    style: importPct != null ? { '--mw-pct': importPct + '%' } : undefined },
                    importPct == null && h(Icon, { name: 'plus', size: 13 }),
                    importPct != null ? `导入 ${importPct}%` : '导入'),
                  h('button', { type: 'button', className: 'mw-ghost', disabled: !!busy, title: '会议助手设置', 'aria-label': '设置', onClick: showSettings },
                    h(Icon, { name: 'settings', size: 14 })))),
                h('input', { type: 'file', name: 'meetingImport', hidden: true, accept: '.wav,.mp3,.m4a,.mp4,.webm,.txt,.md', ref: input, onChange: importMeeting }),
                live ? h('div', { className: 'mw-recording', 'data-status': recordingFault(live) ? 'error' : live.status },
                  h('div', { className: 'mw-row' },
                    h('button', { type: 'button', className: 'mw-rec-status-btn', onClick: () => select(live.id, 'notes'), disabled: !!busy },
                      h('span', { className: 'mw-rec-dot', 'aria-hidden': true }),
                      recordingFault(live) ? '录音异常' : STATUS[live.status]),
                    h('div', { className: 'mw-actions' },
                      h(Elapsed, { meeting: recordDetail, freeze: Boolean(recordingState.pollError) }),
                      h('button', { type: 'button', className: 'mw-rec-note-btn', onClick: () => recorder.setPadOpen(!recordingState.padOpen) },
                        h(Icon, { name: 'note', size: 12 }), recordingState.padOpen ? '收起' : '速记'))),
                  h(DualTelemetry, { meeting: recordDetail }),
                  renderRecordControls())
                  : recordingState.busy === 'start' || recordingState.live?.status === 'starting'
                    ? h('small', { className: 'mw-muted', role: 'status' }, '正在开始录音…') : renderRecordControls(),
                h('div', { className: 'mw-search-wrap' },
                  h(Icon, { name: 'search', size: 13 }),
                  h('input', { type: 'search', className: 'mw-search', placeholder: '搜索标题、纪要或原文…', 'aria-label': '搜索会议',
                    value: query, onChange: (event) => setQuery(event.currentTarget.value) })),
                h('div', { className: 'mw-dates', 'aria-label': '按日期筛选' }, DATES.map(([id, label]) => button(label, {
                  key: id, 'aria-pressed': range === id, onClick: () => setRange(id),
                })))),
              h('ul', { className: 'mw-history' }, matches.items.length ? (() => {
                let lastGroup = '';
                const nodes = [];
                for (const item of matches.items) {
                  const grp = dayGroup(item.createdAt);
                  if (range === 'all' && grp !== lastGroup) {
                    lastGroup = grp;
                    nodes.push(h('li', { key: 'grp-' + grp + '-' + nodes.length, className: 'mw-group-hd', 'aria-hidden': true }, DAY_GROUP_LABELS[grp] || grp));
                  }
                  const prog = item.processingProgress;
                  const progLabel = prog && prog.total > 0 ? ` ${prog.completed}/${prog.total}` : '';
                  const isProc = processing(item.status);
                  const isRec = recording(item.status);
                  const isFail = item.status === 'failed';
                  const showStatus = item.status && item.status !== 'ready';
                  const pct = prog && Number.isFinite(prog.percent) ? prog.percent : null;
                  nodes.push(h('li', { key: item.id },
                    h('button', {
                      type: 'button', className: 'mw-meeting' + (isProc ? ' is-proc' : ''), 'data-meeting-id': item.id,
                      'aria-current': item.id === selected ? 'true' : undefined,
                      title: dateLabel(item.createdAt),
                      disabled: !!busy, onClick: () => { clearNotice(); select(item.id); },
                    },
                    h('strong', null, meetingTitle(item)),
                    h('small', { className: 'mw-meeting-meta' },
                      h('span', { className: 'mw-clock' }, shortDateLabel(item.createdAt)),
                      showStatus && h('span', { className: 'mw-status-pill' + (isRec ? ' is-live' : isFail ? ' is-err' : isProc ? ' is-proc' : '') },
                        h('i', { className: 'mw-status-dot', 'aria-hidden': true }),
                        (STATUS[item.status] ?? item.status) + progLabel),
                      item.warning && h('span', { className: 'mw-row-warn', title: item.warning },
                        h('i', { className: 'mw-warn-dot', 'aria-hidden': true }), '提示')),
                    isProc && h('span', { className: 'mw-row-prog' + (pct == null ? ' is-indet' : ''), 'aria-hidden': true },
                      h('span', { style: pct != null ? { width: Math.max(8, pct) + '%' } : undefined })))));
                }
                return nodes;
              })() : h('li', { className: 'mw-history-empty mw-muted', role: 'status' }, !history ? '正在读取会议历史…' : matches.pending ? '正在搜索纪要和原文…'
                : history.length ? '没有匹配的会议' : '暂无会议'))),
            h('div', { className: 'mw-detail-wrap', onKeyDown: (event) => {
              if (event.key === 'Escape' && preview) { event.stopPropagation(); setPreview(false); }
              else if (event.key === 'Escape' && split) { event.stopPropagation(); closeSplit(); }
            } },
              h('section', { className: 'mw-stage', 'aria-label': '会议详情' },
                h(Toast, { notice, onDismiss: clearNotice }),
                current && h('header', { className: 'mw-header' },
                  h('div', { className: 'mw-header-row' }, h('div', { className: 'mw-header-meta-wrap' },
                    h('h1', null, meetingTitle(current)),
                    h('div', { className: 'mw-muted mw-meta-line' },
                      h('span', { className: 'mw-clock' }, [dateLabel(current.createdAt), current.status !== 'ready' ? STATUS[current.status] : '',
                        current.processingProgress?.total > 0 ? `${current.processingProgress.completed}/${current.processingProgress.total}` : ''].filter(Boolean).join(' · ')),
                      (artifact || hasSource) && h('button', {
                        type: 'button', className: 'mw-tpl-btn', 'data-popover-trigger': 'tpl', title: '切换纪要模板重新生成', disabled: !!busy || !hasSource,
                        onClick: () => { setMoreOpen(false); setRegenOpen((open) => !open); },
                      }, artifact?.template_name || SCENES[artifact?.scene_type] || '通用纪要', h(Icon, { name: 'chevronDown', size: 12 }))),
                    regenOpen && h('div', { ref: regenRef, className: 'mw-pop-menu', role: 'menu', 'aria-label': '切换纪要模板' },
                      h('div', { className: 'mw-pop-title' }, '切换模板重新生成'),
                      templateList.map((tpl) => button(tpl.name + (tpl.isDefaultFallback ? '（默认）' : ''), {
                        key: tpl.id, role: 'menuitem',
                        onClick: () => retry({ templateId: tpl.id, templateName: tpl.name, templateSource: 'manual' }),
                      })),
                      button('取消', { className: 'mw-pop-cancel', onClick: () => setRegenOpen(false) }))),
                    h('div', { className: 'mw-actions' },
                      artifact && h('button', { type: 'button', onClick: () => copyRich(artifact) },
                        h(Icon, { name: 'copy', size: 13 }), '复制纪要'),
                      h('button', {
                        type: 'button', className: 'mw-accent', 'aria-label': '继续对话',
                        disabled: !!busy || !canHandoff || approvedCount === 0,
                        title: approvedCount === 0 ? '请先在下方勾选至少一条「决策 / 行动项」' : '将勾选的已核验事实带入新会话草稿，不会自动发送',
                        onClick: handoff,
                      }, h(Icon, { name: 'chat', size: 13 }), '继续对话',
                        approvedCount > 0 && h('span', { className: 'mw-count-pill', 'aria-hidden': true }, approvedCount)),
                      (artifact || hasSource) && h('div', { className: 'mw-more' },
                        h('button', {
                          type: 'button', className: 'mw-ico-btn', 'aria-label': '更多操作', 'aria-expanded': moreOpen,
                          'data-popover-trigger': 'more', onClick: () => { setRegenOpen(false); setMoreOpen((open) => !open); },
                        }, h(Icon, { name: 'more', size: 15 })),
                        moreOpen && h('div', { ref: moreRef, className: 'mw-pop-menu mw-pop-right', role: 'menu', 'aria-label': '更多操作' },
                          artifact && button('预览富文本输出效果', { onClick: () => { closeMore(); setPreview((open) => !open); } }),
                          artifact && button('复制纯净文本（无时间戳）', { onClick: () => { closeMore(); copy(cleanMinutes(artifact), '已复制纯净文本纪要（无时间戳）。'); } }),
                          (artifact && (current.tracks?.length > 0 || current.transcript)) && h('div', { className: 'mw-pop-sep', role: 'separator' }),
                          artifact && button('切换模板重新生成', { disabled: !!busy || !canHandoff, onClick: () => { closeMore(); setRegenOpen(true); } }),
                          current.tracks?.length > 0 && button('应用术语表重新转写', { disabled: !!busy, onClick: () => { closeMore(); retry({ retranscribe: true }); } }),
                          current.transcript && button('导出转写原文 (.txt)', { onClick: () => { closeMore(); download(current.transcript, meetingTitle(current)); } }))))),
                  h('div', { className: 'mw-header-row mw-tabrow' },
                    h('div', { role: 'tablist', 'aria-label': '会议内容', className: 'mw-tabs' }, TABS.map(([id, label], index) => h('button', {
                      type: 'button',
                      key: id, id: uid + '-' + id, role: 'tab', 'aria-label': label, 'aria-selected': tab === id, 'aria-controls': uid + '-body',
                      tabIndex: tab === id ? 0 : -1, ref: (node) => { tabButtons.current[index] = node; }, onClick: () => changeTab(id),
                      onKeyDown: (event) => {
                        const next = ({ ArrowRight: (index + 1) % TABS.length, ArrowLeft: (index + TABS.length - 1) % TABS.length,
                          Home: 0, End: TABS.length - 1 })[event.key];
                        if (next !== undefined) { event.preventDefault(); changeTab(TABS[next][0]); tabButtons.current[next]?.focus(); }
                      },
                    }, label, id === 'notes' && noteCount > 0 && h('span', { className: 'mw-tab-badge', 'aria-hidden': true }, noteCount)))),
                    tab !== 'transcript' && h('button', {
                      type: 'button', className: 'mw-split-toggle' + (split ? ' is-active' : ''),
                      'aria-label': '分栏对照', disabled: !hasSource, 'aria-expanded': split, onClick: (event) => {
                        if (split) closeSplit(); else { comparisonTrigger.current = event.currentTarget; setSeek(null); setSplit(true); }
                      },
                    }, h(Icon, { name: 'split', size: 13 }), '分栏对照'))),
                h('div', { className: 'mw-scroll' }, h('div', { className: 'mw-reading', id: uid + '-body', role: current ? 'tabpanel' : undefined,
                  'aria-labelledby': current ? uid + '-' + tab : undefined },
                  !current ? h('div', { className: 'mw-empty-hero' },
                    h('div', { className: 'mw-empty-icon' }, h(MeetingIcon, { size: 22 })),
                    h('strong', null, '整理一次会议'),
                    h('p', { className: 'mw-muted' }, '双轨录音或导入音视频与文字稿，沉淀可溯源的会议结论与工作上下文。'),
                    h('div', { className: 'mw-actions' },
                      !live && h('button', { type: 'button', className: 'mw-primary', disabled: !!busy || !recordingState.ready || Boolean(recordingState.pollError), onClick: () => record('start') },
                        h(Icon, { name: 'mic', size: 14 }), '开始录音'),
                      h('button', { type: 'button', disabled: !!busy, onClick: () => input.current?.click() },
                        h(Icon, { name: 'plus', size: 13 }), '导入文件'))) : null,
                  detailError && h('div', { className: 'mw-banner is-err', role: 'alert' }, h(Icon, { name: 'alert', size: 15 }), h('span', null, detailError)),
                  current?.warning && h('div', { className: 'mw-banner is-warn', role: 'status' }, h(Icon, { name: 'alert', size: 15 }), h('span', null, current.warning)),
                  current?.status === 'failed' && h('div', { className: 'mw-card mw-error-card', role: 'alert' }, h('strong', null, '处理失败'),
                    current.error && h('p', null, typeof current.error === 'string' ? current.error : message(current.error)),
                    h('div', { className: 'mw-actions' }, button('重试处理', { onClick: retry, disabled: !!busy }), button('检查设置', { onClick: showSettings, disabled: !!busy }))),
                  busy === 'import' && h('p', { className: 'mw-muted', role: 'status' }, '正在导入会议…'),
                  current?.status === 'stopping' && h('div', { className: 'mw-card mw-state-card', role: 'status' },
                    h('strong', null, '正在停止录音并保存音频…'),
                    h('span', { className: 'mw-muted' }, '请稍候，完成后将自动进入转写与纪要队列。'),
                    h('div', { className: 'mw-progress-track is-indet', 'aria-hidden': true }, h('div'))),
                  current && processing(current.status) && h('div', { className: 'mw-card mw-state-card', role: 'status' },
                    h('strong', null, STATUS[current.status] + (current.processingProgress?.total > 0 ? ` (${current.processingProgress.completed}/${current.processingProgress.total})` : '…')),
                    h('span', { className: 'mw-muted' }, '后台处理中，你可以先记录或查看会中手记，完成后浮球将主动提醒。'),
                    h('div', { className: 'mw-progress-track' + (Number.isFinite(current.processingProgress?.percent) ? '' : ' is-indet'), 'aria-hidden': true },
                      h('div', { style: Number.isFinite(current.processingProgress?.percent) ? { width: Math.max(8, current.processingProgress.percent) + '%' } : undefined }))),
                  current && tab === 'summary' && (artifact ? minutes() : !processing(current.status) && current.status !== 'failed' &&
                    (detail?.id === selected && current.transcript
                      ? h('div', { className: 'mw-card mw-state-card', role: 'status' },
                          h('strong', null, '转写已就绪，待生成纪要'),
                          h('span', { className: 'mw-muted' }, current.summaryPendingReason === 'model_unconfigured'
                            ? '在「设置 → 转写与模型」中选择固定纪要模型并开启发送转写后即可生成结构化纪要。'
                            : '已开启本地仅转写；如需生成结构化纪要，请在设置中允许发送转写给固定模型。'),
                          h('div', { className: 'mw-actions' }, button('生成纪要', { onClick: retry, disabled: !!busy }), button('前往设置', { onClick: showSettings, disabled: !!busy })))
                      : h('p', { className: 'mw-muted' }, detail?.id === selected ? '暂无会议纪要。' : '正在读取会议详情…'))),
                  current && tab === 'notes' && h(Notes, { key: selected, notes: rows(current.notes), submit: (value, noteId, ts) => saveNote(selected, value, noteId, ts),
                    busy: !!busy || detail?.id !== selected, jump: hasSource ? target : null,
                    dirtySync: hasUnsyncedNotes, editableStamp: true,
                    onSync: current?.transcript && !processing(current?.status) ? retry : null }),
                  current && tab === 'transcript' && playback(),
                  fallback.current?.id === selected && h('div', { className: 'mw-card' }, h('p', null, '对话草稿未确认写入。你可以手动复制后粘贴到对话中。'),
                    button('复制对话草稿', { onClick: () => copy(fallback.current.prompt, '已复制对话草稿。') }),
                    h('textarea', { readOnly: true, rows: 4, 'aria-label': '对话草稿', value: fallback.current.prompt }))))),
              preview && artifact && h('div', { className: 'mw-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': '富文本纪要预览',
                onClick: (event) => { if (event.target === event.currentTarget) setPreview(false); } },
                h('div', { className: 'mw-modal-box mw-modal-wide' },
                  h('div', { className: 'mw-row' },
                    h('div', null,
                      h('strong', null, '富文本纪要预览'),
                      h('div', { className: 'mw-muted' }, '已自动剔除原文时间戳，可直接粘贴至邮件 / 文档 / IM')),
                    h('button', { type: 'button', className: 'mw-ico-btn', 'aria-label': '关闭预览', onClick: () => setPreview(false) },
                      h(Icon, { name: 'close', size: 14 }))),
                  h('div', { className: 'mw-richtext-preview', dangerouslySetInnerHTML: { __html: buildCleanOutputs(artifact).html } }),
                  h('div', { className: 'mw-modal-actions' },
                    button('关闭预览', { onClick: () => setPreview(false) }),
                    h('button', { type: 'button', className: 'mw-accent', onClick: () => copyRich(artifact) },
                      h(Icon, { name: 'copy', size: 13 }), '复制富文本')))),
              split && current && h('div', { className: 'mw-split-backdrop', onClick: closeSplit, 'aria-hidden': 'true' }),
              split && current && h('aside', { className: 'mw-split', 'aria-label': '分栏对照' },
                h('div', { className: 'mw-split-head mw-row' }, h('strong', null, '转写原文与原声'),
                  h('button', { type: 'button', className: 'mw-ico-btn', onClick: closeSplit, 'aria-label': '关闭分栏对照', title: '关闭分栏 (Esc)' },
                    h(Icon, { name: 'close', size: 14 }))),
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
    function shortDateLabel(value) {
      if (value == null) return '';
      const date = new Date(value);
      if (Number.isNaN(+date)) return '';
      const hm = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      const grp = dayGroup(value);
      if (grp === 'today') return hm;
      if (grp === 'yesterday') return '昨天 ' + hm;
      const md = date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
      return md + ' ' + hm;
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

    function Minutes({ artifact, version, approved, locked, mark, onToggleAll, evidence, keyPeople = [], onUpdateField }) {
      const [pop, setPop] = useState(null);
      const [custom, setCustom] = useState('');
      const popRef = useRef(null);
      usePopoverDismiss(pop ? JSON.stringify(pop) : '', popRef, useCallback(() => setPop(null), []));
      const { summaries, decisions, actions, questions, review } = minuteView(artifact);
      const sections = [
        ['会议要点', summaries, null, 'mw-sec-summary'],
        ['决策', decisions, 'd', 'mw-sec-decisions'],
        ['行动项', actions, 'a', 'mw-sec-actions'],
        ['未决问题', questions, null, 'mw-sec-questions'],
        ['待核对（复制时不包含）', review, null, 'mw-sec-questions'],
      ];
      const allIds = [
        ...sections[1][1].map((_, i) => 'd:' + i),
        ...sections[2][1].map((_, i) => 'a:' + i),
      ];
      const totalReviewable = allIds.length;
      const allSelected = totalReviewable > 0 && approved.length >= totalReviewable;
      function openPop(idx, field) { setCustom(''); setPop({ idx, field }); }
      function applyField(idx, field, val) {
        const clean = text(val).trim();
        if (!clean || !onUpdateField) return;
        onUpdateField(idx, field, clean);
        setPop(null); setCustom('');
      }
      const dueOpts = ['今天下班前', '明天', '本周五', '下周一', '待确认'];
      return h('div', { className: 'mw-minutes' },
        totalReviewable > 0 && h('div', { className: 'mw-review-bar' },
          h('div', { className: 'mw-review-stat' },
            h('span', { className: 'mw-clock mw-review-count' }, '已审核 ' + approved.length + ' / ' + totalReviewable),
            version != null && h('span', { className: 'mw-muted mw-clock' }, 'v' + version),
            h('span', { className: 'mw-muted mw-review-hint' }, '勾选确认事实后，点右上角「继续对话」带入新会话')),
          onToggleAll && button(allSelected ? '清空已选' : '全选事实', {
            className: 'mw-ghost mw-review-toggle', disabled: locked,
            onClick: () => onToggleAll(allSelected ? [] : allIds),
          })),
        sections.filter(([, items]) => items.length).map(([name, items, prefix, secClass]) => h('section', { key: name, className: secClass }, h('h2', null, name),
          h('ul', null, items.map((item, idx) => {
            if (typeof item === 'string') return h('li', { key: idx }, item);
            const id = prefix && prefix + ':' + idx;
            const isApproved = Boolean(id && approved.includes(id));
            const stamp = item.evidence_timestamp;
            const start = text(stamp).split(/\s*[-–—]\s*/)[0];
            const statement = item.statement || item.task || item.question;
            const ownerVal = item.owner || '待确认';
            const dueVal = item.due_date || '待确认';
            const showOwnerPop = pop?.idx === idx && pop?.field === 'owner';
            const showDuePop = pop?.idx === idx && pop?.field === 'due_date';
            return h('li', { key: idx, className: isApproved ? 'is-approved' : undefined },
              id ? h('label', { className: 'mw-review-label' }, h('input', { type: 'checkbox', checked: isApproved,
                disabled: locked, onChange: () => mark(id), 'aria-label': '审核：' + statement }), h('span', null, statement)) : statement,
              item.context && h('div', { className: 'mw-muted mw-item-context' }, item.context),
              (item.task || stamp) && h('div', { className: 'mw-item-meta' },
                item.task && h('span', { className: 'mw-inline-wrap' },
                  button('负责人：' + ownerVal, { className: 'mw-chip' + (ownerVal === '待确认' ? ' warn' : ''), 'data-popover-trigger': 'owner',
                    disabled: locked || !onUpdateField, onClick: () => showOwnerPop ? setPop(null) : openPop(idx, 'owner') }),
                  showOwnerPop && h('div', { ref: popRef, className: 'mw-pop-menu mw-pop-inline', role: 'dialog', 'aria-label': '指定负责人' },
                    h('div', { className: 'mw-pop-title' }, '指定负责人（不修改原文）'),
                    keyPeople.map((p) => button(p.name + (p.role ? ' · ' + p.role : ''), { key: p.name, onClick: () => applyField(idx, 'owner', p.name) })),
                    h('div', { className: 'mw-pop-input' },
                      h('input', { value: custom, placeholder: '自定义姓名…', onChange: (e) => setCustom(e.currentTarget.value),
                        onKeyDown: (e) => { if (e.key === 'Enter') applyField(idx, 'owner', custom); if (e.key === 'Escape') setPop(null); } }),
                      button('确定', { onClick: () => applyField(idx, 'owner', custom) }),
                      h('button', { type: 'button', className: 'mw-ico-btn', 'aria-label': '关闭', onClick: () => setPop(null) }, h(Icon, { name: 'close', size: 12 }))))),
                item.task && h('span', { className: 'mw-inline-wrap' },
                  button('截止：' + dueVal, { className: 'mw-chip' + (dueVal === '待确认' ? ' warn' : ''), 'data-popover-trigger': 'due',
                    disabled: locked || !onUpdateField, onClick: () => showDuePop ? setPop(null) : openPop(idx, 'due_date') }),
                  showDuePop && h('div', { ref: popRef, className: 'mw-pop-menu mw-pop-inline', role: 'dialog', 'aria-label': '指定截止日期' },
                    h('div', { className: 'mw-pop-title' }, '指定截止日期'),
                    dueOpts.map((d) => button(d, { key: d, onClick: () => applyField(idx, 'due_date', d) })),
                    h('div', { className: 'mw-pop-input' },
                      h('input', { value: custom, placeholder: '如：12月10日', onChange: (e) => setCustom(e.currentTarget.value),
                        onKeyDown: (e) => { if (e.key === 'Enter') applyField(idx, 'due_date', custom); if (e.key === 'Escape') setPop(null); } }),
                      button('确定', { onClick: () => applyField(idx, 'due_date', custom) }),
                      h('button', { type: 'button', className: 'mw-ico-btn', 'aria-label': '关闭', onClick: () => setPop(null) }, h(Icon, { name: 'close', size: 12 }))))),
                stamp && (secondsOf(start) !== null || item.evidence_source === 'user_note'
                  ? button(stamp, { className: 'mw-stamp mw-stamp-end', title: '查看证据', onClick: (event) => evidence(event, start, item.evidence_source) })
                  : h('span', { className: 'mw-muted mw-stamp-end' }, stamp))));
          })))));
    }
    function Notes({ notes, submit, busy, jump, onSync, dirtySync = true, draftKey = '', footerHint = '', emptyText = '暂无会中手记。', editableStamp = false }) {
      const [draft, setDraft] = useState(() => (draftKey ? NOTE_DRAFTS.get(draftKey) || '' : ''));
      const [editId, setEditId] = useState(null);
      const [editText, setEditText] = useState('');
      const [editTs, setEditTs] = useState('');
      const updateDraft = (val) => {
        setDraft(val);
        if (draftKey) {
          if (val) NOTE_DRAFTS.set(draftKey, val);
          else NOTE_DRAFTS.delete(draftKey);
        }
      };
      function autoGrow(el) {
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = Math.min(84, el.scrollHeight) + 'px';
      }
      function addNote(event) {
        event?.preventDefault?.();
        if (busy || !draft.trim()) return;
        Promise.resolve(submit(draft.trim())).then((saved) => { if (saved) updateDraft(''); }, () => {});
      }
      function saveInline(note, fromBlur = false) {
        const noteId = note.id;
        if (editId !== noteId) return;
        const clean = editText.trim();
        const stamp = editTs.trim();
        const stampValid = !stamp || secondsOf(stamp) !== null;
        const originalStamp = note.ts || (typeof note.atMs === 'number' ? clock(note.atMs / 1000) : '');
        const tsChanged = editableStamp && stampValid && stamp && stamp !== originalStamp;
        if (!clean || (!tsChanged && clean === note.text) || !stampValid) {
          if (!fromBlur && !stampValid) return; // keep editing an invalid stamp
          setEditId(null); setEditText(''); setEditTs('');
          return;
        }
        if (busy) {
          if (fromBlur) { setEditId(null); setEditText(''); setEditTs(''); }
          return;
        }
        Promise.resolve(submit(clean, noteId, tsChanged ? stamp : undefined)).then((saved) => { if (saved) { setEditId(null); setEditText(''); setEditTs(''); } }, () => {});
      }
      return h('div', { className: 'mw-notes mw-card' },
        onSync && notes.length > 0 && h('div', { className: 'mw-notes-bar' + (dirtySync ? ' is-dirty' : '') },
          h('span', { className: 'mw-muted' }, dirtySync ? '手记有新改动，可融合更新至纪要' : '手记与转写原文隔离保存，当前已与纪要同步'),
          button('根据最新手记更新纪要', { className: dirtySync ? 'mw-accent' : '', disabled: busy, onClick: onSync })),
        notes.length ? h('ul', null, notes.map((note) => {
          const tsLabel = note.ts || (typeof note.atMs === 'number' ? clock(note.atMs / 1000) : '—:—');
          const isEditing = editId === note.id;
          return h('li', { key: note.id },
            jump && typeof note.atMs === 'number' ? button(tsLabel, { className: 'mw-stamp', title: '定位手记时间', onClick: (event) => jump(event, clock(note.atMs / 1000)) })
              : h('span', { className: 'mw-clock mw-muted' }, tsLabel),
            isEditing ? h('div', { className: 'mw-note-inline' },
              editableStamp && h('input', { className: 'mw-note-ts-input', value: editTs, 'aria-label': '手记时间戳（MM:SS）',
                placeholder: 'MM:SS', maxLength: 8, disabled: busy,
                title: '可改写这条手记对应的时间点（MM:SS 或 H:MM:SS），用于对齐原声',
                onChange: (event) => setEditTs(event.currentTarget.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') { event.preventDefault(); saveInline(note, false); }
                  else if (event.key === 'Escape') { setEditId(null); setEditText(''); setEditTs(''); }
                } }),
              h('textarea', { value: editText, rows: 1, autoFocus: true, readOnly: busy, 'aria-label': '编辑手记内容',
                onFocus: (event) => {
                  autoGrow(event.currentTarget);
                  const len = event.currentTarget.value.length;
                  event.currentTarget.setSelectionRange(len, len);
                },
                onChange: (event) => { setEditText(event.currentTarget.value); autoGrow(event.currentTarget); },
                onBlur: (event) => {
                  // Moving focus into the stamp input is still "editing this note".
                  if (editableStamp && event.relatedTarget?.classList?.contains('mw-note-ts-input')) return;
                  saveInline(note, true);
                },
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
                    event.preventDefault();
                    saveInline(note, false);
                  } else if (event.key === 'Escape') {
                    setEditId(null); setEditText(''); setEditTs('');
                  }
                } }))
              : h('span', { className: 'mw-note-text', title: '点击直接修改（Enter 保存，失焦自动保存）',
                onClick: () => { if (!busy) { setEditId(note.id); setEditText(note.text); setEditTs(note.ts || (typeof note.atMs === 'number' ? clock(note.atMs / 1000) : '')); } } }, note.text),
            !isEditing && h('button', { type: 'button', className: 'mw-note-del', disabled: busy, 'aria-label': '删除手记', title: '删除手记',
              onClick: () => Promise.resolve(submit('', note.id)).catch(() => {}) }, h(Icon, { name: 'close', size: 12 })));
        }))
          : h('p', { className: 'mw-muted mw-note-empty' }, emptyText),
        h('form', { className: 'mw-note-form', onSubmit: addNote },
          h('div', { className: 'mw-note-input-row' },
            h('textarea', { value: draft, readOnly: busy, rows: 1, placeholder: '随手记一点什么… (Enter)', 'aria-label': '手记内容',
              onChange: (event) => { updateDraft(event.currentTarget.value); autoGrow(event.currentTarget); },
              onKeyDown: (event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
                  event.preventDefault();
                  addNote(event);
                }
              } }),
            h('button', { type: 'submit', className: 'mw-accent mw-note-send', disabled: busy || !draft.trim(),
              title: '添加手记 (Enter)', 'aria-label': '添加手记' }, h(Icon, { name: 'send', size: 13 }))),
          footerHint && h('div', { className: 'mw-note-hint' }, footerHint)));
    }

    const SPEAKER_LINE = /^((?:Speaker\s*[\w-]+|说话人\s*[\w-]+|发言人\s*[\w-]+|参会人\s*[\w-]+|音轨\s*\d+)(?:\s*[（(][^）)]{1,16}[）)])?|(?!(?:注意|提示|备注|说明|结论|摘要|决策|问题|风险|待办|总结|时间|日期|背景|目标|议题|补充|重点|例如|比如|https?)(?:[：:]|$))(?:[\u4e00-\u9fff]{2,4}|[A-Za-z][A-Za-z0-9._-]{1,15}(?:\s+[A-Za-z][A-Za-z0-9._-]{1,15})?))([：:])\s*(.*)$/i;

    function Playback({ transcript, tracks, seek, onSeek, userSpeakerMap = {}, keyPeople = [], onMapSpeaker }) {
      const audio = useRef(null), anchor = useRef(null), offset = useRef(0), speakerPopRef = useRef(null);
      const [activeTrack, setTrack] = useState(null);
      const [search, setSearch] = useState('');
      const [error, setError] = useState('');
      const [playing, setPlaying] = useState(false);
      const [time, setTime] = useState(0);
      const [duration, setDuration] = useState(0);
      const [speakerPop, setSpeakerPop] = useState(null);
      const [customSpeaker, setCustomSpeaker] = useState('');
      usePopoverDismiss(speakerPop !== null ? String(speakerPop) : '', speakerPopRef, useCallback(() => setSpeakerPop(null), []));
      const available = rows(tracks).filter((track) => text(track.url));
      const track = available.find(({ id }) => id === activeTrack) ?? available[0];
      // The host returns logical API URLs. Resolve those below the browser mount,
      // using the same cookie context as the app; never request arbitrary origins.
      const url = track && mediaUrl(track.url);
      const lines = useMemo(() => text(transcript).split(/\r?\n/).map((line, index) => {
        const match = line.match(STAMP);
        const stamp = match?.[1] ?? match?.[2];
        const body = stamp ? line.replace(STAMP, '').trimStart() : line;
        const spMatch = body.match(SPEAKER_LINE);
        return { line, index, stamp, seconds: stamp ? secondsOf(stamp) : null,
          speaker: spMatch?.[1] ?? '', sep: spMatch?.[2] ?? '', rest: spMatch ? spMatch[3] : body };
      }), [transcript]);
      const matched = useMemo(() => seek && (lines.find((line) => line.seconds != null && line.seconds === seek.seconds)
        ?? lines.reduce((best, line) => line.seconds != null && line.seconds <= seek.seconds && (!best || line.seconds > best.seconds) ? line : best, null)), [lines, seek]);
      useEffect(() => { setSearch(''); }, [seek]);
      useEffect(() => { anchor.current?.scrollIntoView({ block: 'nearest' }); }, [matched, search]);
      function position(seconds) {
        const player = audio.current;
        if (!player || !Number.isFinite(seconds)) return;
        offset.current = seconds;
        if (player.readyState > 0) {
          player.currentTime = Math.min(seconds, Number.isFinite(player.duration) ? player.duration : seconds);
          setTime(player.currentTime);
        }
      }
      useEffect(() => { if (seek?.seconds != null) position(seek.seconds); }, [seek]);
      useEffect(() => { setError(''); setPlaying(false); setTime(0); setDuration(0); }, [url]);
      function togglePlay() {
        const player = audio.current;
        if (!player) return;
        if (player.paused) player.play().catch(() => setError('无法播放此音轨。'));
        else player.pause();
      }
      function scrubAt(barEl, clientX) {
        const player = audio.current;
        if (!barEl || !player || !Number.isFinite(player.duration) || player.duration <= 0) return;
        const rect = barEl.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
        position(ratio * player.duration);
      }
      function startScrub(event) {
        const barEl = event.currentTarget;
        const doc = barEl.ownerDocument || document;
        const win = doc.defaultView || window;
        scrubAt(barEl, event.clientX);
        const onMove = (ev) => scrubAt(barEl, ev.clientX);
        const onUp = () => {
          win.removeEventListener('pointermove', onMove);
          win.removeEventListener('pointerup', onUp);
          win.removeEventListener('pointercancel', onUp);
        };
        win.addEventListener('pointermove', onMove);
        win.addEventListener('pointerup', onUp);
        win.addEventListener('pointercancel', onUp);
      }
      function onScrubKey(event) {
        const player = audio.current;
        if (!player || !Number.isFinite(player.duration) || player.duration <= 0) return;
        const step = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -5
          : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 5
          : event.key === 'PageDown' ? -15 : event.key === 'PageUp' ? 15 : null;
        if (step !== null) {
          event.preventDefault();
          position(Math.max(0, Math.min(player.duration, (player.currentTime || 0) + step)));
        } else if (event.key === 'Home') {
          event.preventDefault();
          position(0);
        } else if (event.key === 'End') {
          event.preventDefault();
          position(player.duration);
        }
      }
      function applySpeaker(raw, mapped) {
        if (onMapSpeaker) onMapSpeaker(raw, mapped);
        setSpeakerPop(null);
        setCustomSpeaker('');
      }
      const pct = duration > 0 ? Math.min(100, (time / duration) * 100) : 0;
      return h('div', { className: 'mw-playback' },
        h('div', { className: 'mw-playback-sticky' },
          url ? h('div', { className: 'mw-player' }, h('div', { className: 'mw-row' }, h('strong', null, '原声回放'),
            available.length > 1 && available.length <= 3
              ? h('div', { className: 'mw-track-switch', role: 'group', 'aria-label': '播放音轨' }, available.map((item) => button(item.label || item.id, {
                key: item.id, 'aria-pressed': track.id === item.id, onClick: () => {
                  if (audio.current?.readyState > 0) offset.current = audio.current.currentTime;
                  setTrack(item.id);
                },
              })))
              : available.length > 3 ? h('label', null, '音轨 ', h('select', { value: track.id, 'aria-label': '播放音轨', onChange: (event) => {
                if (audio.current?.readyState > 0) offset.current = audio.current.currentTime;
                setTrack(event.currentTarget.value);
              } }, available.map((item) => h('option', { key: item.id, value: item.id }, item.label || item.id))))
                : h('span', { className: 'mw-muted' }, track.label)),
            h('div', { className: 'mw-audio-row' },
              h('button', { type: 'button', className: 'mw-play-circle', 'aria-label': playing ? '暂停原声' : '播放原声控制', onClick: togglePlay },
                h(Icon, { name: playing ? 'pause' : 'play', size: 12 })),
              h('div', { className: 'mw-scrub-bar', role: 'slider', tabIndex: 0, 'aria-label': '播放进度', 'aria-valuemin': 0,
                'aria-valuemax': Math.round(duration || 0), 'aria-valuenow': Math.round(time),
                'aria-valuetext': clock(time) + ' / ' + (duration > 0 ? clock(duration) : '00:00'),
                onPointerDown: startScrub, onKeyDown: onScrubKey },
                h('div', { className: 'mw-scrub-track' },
                  h('div', { className: 'mw-scrub-fill', style: { width: pct + '%' } }),
                  h('span', { className: 'mw-scrub-thumb', style: { left: pct + '%' }, 'aria-hidden': true }))),
              h('span', { className: 'mw-clock mw-muted' }, clock(time) + ' / ' + (duration > 0 ? clock(duration) : '00:00'))),
            h('audio', { key: url, preload: 'metadata', ref: audio, src: url, controls: true, inert: '', 'aria-hidden': true, 'aria-label': '播放原声', className: 'mw-audio-hidden',
              onLoadedMetadata: () => { if (audio.current) setDuration(audio.current.duration || 0); position(offset.current); },
              onTimeUpdate: () => { if (audio.current) setTime(audio.current.currentTime || 0); },
              onPlay: () => setPlaying(true), onPause: () => setPlaying(false), onEnded: () => setPlaying(false),
              onError: () => setError('无法播放此音轨。') }),
            error && h('span', { className: 'mw-error-inline', role: 'status' }, error))
            : h('p', { className: 'mw-muted mw-no-audio' }, '没有可播放的原声。'),
          transcript && h('div', { className: 'mw-search-wrap' },
            h(Icon, { name: 'search', size: 13 }),
            h('input', { type: 'search', className: 'mw-search', placeholder: '在转写原文中检索…', 'aria-label': '检索转写原文', value: search,
              onChange: (event) => setSearch(event.currentTarget.value) }))),
        transcript ? h('div', { className: 'mw-transcript', 'aria-label': '只读转写原文' }, lines.filter(({ line }) => !search || line.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
            .map(({ line, index, stamp, seconds, speaker, sep, rest }) => {
              const displaySpeaker = speaker && userSpeakerMap?.[speaker] ? `${userSpeakerMap[speaker]} (${speaker})` : speaker;
              const popOpen = speakerPop === index;
              return h('div', { key: index, ref: matched?.index === index ? anchor : undefined,
                className: 'mw-tx-line' + (matched?.index === index ? ' mw-highlight' : '') },
                h('div', { className: 'mw-tx-ts' },
                  stamp ? button(stamp, { className: 'mw-stamp', onClick: () => onSeek({ timestamp: stamp, seconds }), title: '定位到 ' + stamp }) : null),
                h('div', { className: 'mw-tx-body' },
                  speaker ? h('span', { className: 'mw-inline-wrap' },
                    button(displaySpeaker, { className: 'mw-speaker-link', 'data-popover-trigger': 'speaker', title: '点说话人可备注姓名',
                      disabled: !onMapSpeaker, onClick: () => { setCustomSpeaker(''); setSpeakerPop(popOpen ? null : index); } }),
                    popOpen && h('div', { ref: speakerPopRef, className: 'mw-pop-menu mw-pop-inline', role: 'dialog', 'aria-label': '备注说话人姓名' },
                      h('div', { className: 'mw-pop-title' }, '为 ' + speaker + ' 备注姓名'),
                      keyPeople.map((p) => button(p.name + (p.role ? ' · ' + p.role : ''), { key: p.name, onClick: () => applySpeaker(speaker, p.name) })),
                      h('div', { className: 'mw-pop-input' },
                        h('input', { value: customSpeaker, placeholder: '自定义姓名…', onChange: (e) => setCustomSpeaker(e.currentTarget.value),
                          onKeyDown: (e) => { if (e.key === 'Enter') applySpeaker(speaker, customSpeaker); if (e.key === 'Escape') setSpeakerPop(null); } }),
                        button('确定', { onClick: () => applySpeaker(speaker, customSpeaker) })),
                      userSpeakerMap?.[speaker] && button('恢复匿名 (' + speaker + ')', { onClick: () => applySpeaker(speaker, '') }),
                      button('关闭', { className: 'mw-pop-cancel', onClick: () => setSpeakerPop(null) })),
                    sep, ' ', rest)
                    : (rest || (stamp ? '' : '\u00a0'))));
            }))
          : h('p', { className: 'mw-muted' }, '暂无转写原文。'));
    }

    function mediaUrl(value) {
      try {
        const logical = value.startsWith('/api/meeting-workspace/') ? value.slice(1) : value;
        const url = new URL(logical, document.baseURI);
        return url.origin === window.location.origin && /^https?:$/.test(url.protocol) ? url.href : null;
      } catch { return null; }
    }

    function validateGlossaryLines(rawText) {
      const lines = text(rawText).split(/\r?\n/);
      let count = 0;
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const parts = line.split('=>');
        const canonical = parts[0]?.trim();
        const aliases = parts[1]?.split(',').map((a) => a.trim()).filter(Boolean);
        if (parts.length !== 2 || !canonical || !aliases?.length) return { ok: false, count, error: '每行须使用「规范词 => 别名1, 别名2」格式。' };
        count++;
      }
      return { ok: true, count, error: '' };
    }

    // Settings → 录音设备: one card per track, its device select, and a test button in the card
    // header. Nothing about testing is on screen until it is used. The test opens exactly the
    // endpoints a recording would open, so a green line here means the meeting will hear the
    // same device.
    function AudioDeviceSettings({ settings, update, busy, listDevices, testDevices, cancelTest, recordingActive }) {
      const [inventory, setInventory] = useState(null);
      const [loadError, setLoadError] = useState('');
      const [loading, setLoading] = useState(false);
      const [test, setTest] = useState(null);
      const seqRef = useRef(0);
      const loadSeqRef = useRef(0);
      // Device inventory RPCs are serialized: a long probe never races a refresh, and a
      // late duplicate click cannot resurrect a stale "测试中…" banner.
      const inventoryBusyRef = useRef(false);
      const load = useCallback(async () => {
        if (typeof listDevices !== 'function' || inventoryBusyRef.current) return;
        const seq = ++loadSeqRef.current;
        inventoryBusyRef.current = true;
        setLoading(true); setLoadError('');
        try {
          const value = await listDevices();
          if (seq === loadSeqRef.current) setInventory(value);
        } catch (error) {
          if (seq === loadSeqRef.current) setLoadError(message(error));
        } finally {
          inventoryBusyRef.current = false;
          if (seq === loadSeqRef.current) setLoading(false);
        }
      }, [listDevices]);
      useEffect(() => { load(); }, [load]);
      // Unmount (or settings close) invalidates both pending operations so no late
      // resolution writes state after the panel is gone.
      useEffect(() => () => {
        seqRef.current++; loadSeqRef.current++;
        try { cancelTest?.(); } catch {}
      }, [cancelTest]);
      // Each track is tested on its own: the mic card proves the microphone, the system card
      // proves loopback capture with the built-in chime. One probe per track, so a silent
      // microphone can never paint the system result red or vice versa.
      const stopTrack = (track) => {
        try { cancelTest?.(); } catch {}
        setTest((prev) => ({ ...prev, [track]: null }));
      };
      async function runTrack(track) {
        if (typeof testDevices !== 'function' || !settings || recordingActive) return;
        const seq = ++seqRef.current;
        setTest((prev) => ({ ...prev, [track]: { loading: true, ok: null, rms: null, notes: [], message: track === 'mic'
          ? '正在采集 4 秒 · 请对着麦克风说一句话'
          : '正在播放提示音并采集 4 秒 · 请留意能否听到' } }));
        let res;
        try {
          res = await testDevices({
            micDeviceId: track === 'mic' ? text(settings.micDeviceId) : '',
            systemDeviceId: track === 'sys' ? text(settings.systemDeviceId) : '',
            playTestTone: track === 'sys',
            track: track === 'mic' ? 'mic' : 'system',
          });
          if (seq !== seqRef.current) return;
        } catch (error) {
          if (seq === seqRef.current) setTest((prev) => ({ ...prev, [track]: { loading: false, ok: false, rms: null, notes: [], message: message(error) } }));
          return;
        }
        const tel = res?.telemetry || {};
        const rms = Number(track === 'mic' ? tel.micRms : tel.sysRms);
        const heard = Number.isFinite(rms) && rms >= SILENCE_RMS;
        const open = res?.open || {};
        const tone = res?.testTone || null;
        // A probe can only prove the endpoint it actually captured. If the chime never
        // reached that endpoint, a loud reading belongs to some other device and must not
        // turn the line green: that is exactly how a wrong endpoint used to look healthy.
        const toneUnproven = track === 'sys' && tone && tone.played && tone.matchesCapture === false;
        const notes = [];
        let head;
        if (track === 'mic') {
          head = heard ? '麦克风正常' : '未检测到声音 · 请对着麦克风说话后再试';
          if (open.micFallback) notes.push('所选麦克风不可用，已回退到 Windows 默认设备');
        } else {
          head = toneUnproven ? '提示音没有进入采集设备 · 请检查系统音量与静音'
            : heard ? '系统声音正常' : '未检测到声音 · 请确认会议软件正在出声，或检查系统是否静音';
          const followed = rows(open.sysFollowedNames).map((name) => text(name).trim()).filter(Boolean);
          if (followed.length) notes.push('已监听 ' + followed.length + ' 个输出：' + followed.join('、'));
          else if (text(open.sysEndpointName)) notes.push('采集自「' + open.sysEndpointName + '」');
          if (open.sysFallback) notes.push('所选设备不可用，已回退到 Windows 默认设备');
        }
        const warning = (Array.isArray(res?.warnings) ? res.warnings : [])
          .find((item) => item?.code === 'RECORDER_TONE_FAILED' || item?.code === 'RECORDER_TONE_ENDPOINT_MISMATCH');
        if (warning?.message) notes.push(warning.message);
        setTest((prev) => ({ ...prev, [track]: { loading: false, ok: heard && !toneUnproven, rms: heard ? rms : 0, head, notes } }));
      }
      if (!settings) return null;
      const captureList = rows(inventory?.capture);
      const renderList = rows(inventory?.render);
      const nameOf = (list, id) => list.find((item) => item.id === id)?.name || '';
      const missingPin = (list, id) => Boolean(text(id)) && Boolean(inventory) && !list.some((item) => item.id === id);
      // "自动" follows every playback device, so the only alternative worth offering is a pin.
      const sysPinned = Boolean(text(settings.systemDeviceId));
      const locked = !!busy || loading;
      const dbText = (rms) => Number(rms) > 0 ? Math.max(-100, 20 * Math.log10(Number(rms))).toFixed(0) + ' dB' : '静音';
      // A test result is one status line with its meter; extra notes only explain a problem.
      const testResult = (track) => {
        const result = test?.[track];
        if (!result) return null;
        return h('div', { className: 'mw-test-result' + (result.loading ? ' is-loading' : result.ok ? ' ok' : ' err'), role: 'status' },
          h('div', { className: 'mw-test-line' },
            h('i', { className: 'mw-test-dot', 'aria-hidden': true }),
            h('span', null, result.loading ? result.message : result.head),
            !result.loading && h('span', { className: 'mw-test-meter' },
              h(VolMeter, { active: true, paused: false, level: Number(result.rms), label: track === 'mic' ? '麦' : '扬', track }),
              h('span', { className: 'mw-muted' }, dbText(result.rms)))),
          result.notes.map((note) => h('div', { key: note, className: 'mw-test-note' }, note)));
      };
      const testButton = (track) => {
        const running = Boolean(test?.[track]?.loading);
        const otherRunning = Boolean(test?.[track === 'mic' ? 'sys' : 'mic']?.loading);
        return h('button', { type: 'button', className: 'mw-test-btn', disabled: !!busy || loading || recordingActive || (!running && otherRunning),
          onClick: () => (running ? stopTrack(track) : runTrack(track)) },
          h(Icon, { name: running ? 'stop' : 'play', size: 11 }), running ? '停止' : '测试');
      };
      const micMissing = missingPin(captureList, settings.micDeviceId);
      const sysMissing = missingPin(renderList, settings.systemDeviceId);
      return h('div', null,
        recordingActive && h('p', { className: 'mw-chip warn', role: 'status' }, '正在录音，结束录音后才能测试设备。'),
        loadError && h('p', { className: 'mw-error', role: 'alert' }, '设备列表读取失败：' + loadError),
        h('section', { className: 'mw-card mw-device-card' },
          h('div', { className: 'mw-device-head' }, h('h2', null, '麦克风'), testButton('mic')),
          h('p', { className: 'mw-muted' }, '录制你的声音。'),
          h('label', null, '麦克风',
            h('select', { name: 'micDeviceId', value: text(settings.micDeviceId), disabled: locked,
              onChange: (event) => update({ micDeviceId: event.currentTarget.value }) },
              h('option', { value: '' }, '跟随 Windows 默认' + (inventory?.captureDefaultConsole ? '（' + nameOf(captureList, inventory.captureDefaultConsole) + '）' : '')),
              micMissing && h('option', { value: settings.micDeviceId }, '已保存的设备（当前不可用）'),
              captureList.map((item) => h('option', { key: item.id, value: item.id }, item.name || item.id)))),
          micMissing && h('p', { className: 'mw-chip warn', role: 'status' }, '所选麦克风当前不在线；录音时将自动回退到默认设备。'),
          testResult('mic')),
        h('section', { className: 'mw-card mw-device-card' },
          h('div', { className: 'mw-device-head' }, h('h2', null, '系统声音（对方声音）'), testButton('sys')),
          h('p', { className: 'mw-muted' }, '录制电脑正在播放的声音。会议软件切换耳机或扬声器时会自动跟上。'),
          h('div', { className: 'mw-device-source' },
            h('label', null, '声音来源',
              h('select', { name: 'systemSource', value: sysPinned ? 'manual' : 'auto', disabled: locked,
                // Saving always stores the "follow every output" policy; the older
                // communications / process policies are no longer offered.
                onChange: (event) => update(event.currentTarget.value === 'manual'
                  ? { systemCapturePolicy: 'default', systemDeviceId: renderList[0]?.id ?? '' }
                  : { systemCapturePolicy: 'default', systemDeviceId: '' }) },
                h('option', { value: 'auto' }, '自动（全部播放设备）'),
                h('option', { value: 'manual', disabled: !renderList.length }, '仅指定设备')),
              sysPinned && h('select', { name: 'systemDeviceId', value: text(settings.systemDeviceId), disabled: locked,
                'aria-label': '系统声音设备',
                onChange: (event) => update({ systemDeviceId: event.currentTarget.value }) },
                sysMissing && h('option', { value: settings.systemDeviceId }, '已保存的设备（当前不可用）'),
                renderList.map((item) => h('option', { key: item.id, value: item.id }, item.name || item.id))))),
          sysMissing && h('p', { className: 'mw-chip warn', role: 'status' }, '所选设备当前不在线；录音时将自动回退到默认设备。'),
          testResult('sys')));
    }

    function Settings({ config, setConfig, close, save, prepare, cancelPrepare, speech, speechError, isPreparingSpeech, teamsStatus, testExternalAsr, listAudioDevices, testAudioDevices, cancelAudioTest, recordingActive, dirty, busy, notice, onDismissNotice, onLocalNotice }) {
      const [stab, setStab] = useState('asr');
      const [mirrorUrl, setMirrorUrl] = useState('');
      const [localModelPath, setLocalModelPath] = useState('');
      const [personName, setPersonName] = useState('');
      const [personRole, setPersonRole] = useState('');
      const [tplModal, setTplModal] = useState(null);
      const [leaveConfirm, setLeaveConfirm] = useState(false);
      const [probeState, setProbeState] = useState(null);
      const [showApiKey, setShowApiKey] = useState(false);
      const [confirmBeforeRecord, setConfirmBeforeRecord] = useState(() => {
        try { return typeof localStorage === 'undefined' || localStorage.getItem('mw.skipStartConfirm') !== '1'; } catch { return true; }
      });
      const settings = config?.settings;
      const options = rows(config?.models);
      const modelIndex = settings ? options.findIndex((entry) => entry.provider === settings.summaryProvider && entry.model === settings.summaryModel) : -1;
      const update = (fields) => setConfig((previous) => ({ ...previous, settings: { ...previous.settings, ...fields } }));
      const consent = (name, label) => h('label', { className: 'mw-consent' },
        h('input', { type: 'checkbox', name, checked: settings[name] === true, disabled: !!busy,
          onChange: (event) => update({ [name]: event.currentTarget.checked }) }), label);
      const navItems = [['asr', '转写与模型'], ['audio', '录音设备'], ['glossary', '关键人与术语表'], ['templates', '纪要模板'], ['teams', '开会提醒']];
      const people = resolvedPeople(settings);
      const templates = resolvedTemplates(settings);
      const glossaryCheck = validateGlossaryLines(settings?.glossaryText);

      function addPerson() {
        const name = personName.trim();
        if (!name || !settings) return;
        if (people.some((p) => p.name === name)) return;
        update({ keyPeople: [...people, { name, role: personRole.trim() }] });
        setPersonName(''); setPersonRole('');
      }
      function removePerson(name) {
        update({ keyPeople: people.filter((p) => p.name !== name) });
      }
      function saveTplForm() {
        if (!tplModal) return;
        const name = tplModal.name.trim(), trigger = tplModal.trigger.trim(), prompt = tplModal.prompt.trim();
        if (!name || !trigger) return;
        let nextTemplates;
        if (!tplModal.id) {
          nextTemplates = [...templates, { id: 'custom-' + Date.now(), name, builtin: false, isDefaultFallback: false,
            trigger, prompt: prompt || '按结构化纪要输出，并严格遵守事实防幻觉规则。' }];
        } else {
          nextTemplates = templates.map((t) => t.id === tplModal.id ? { ...t, name, trigger, prompt } : t);
        }
        update({ templates: nextTemplates });
        setTplModal(null);
        save({ templates: nextTemplates }, { partial: true });
      }
      function resetTpl(id) {
        const def = DEFAULT_TEMPLATES.find((t) => t.id === id);
        if (!def) return;
        const nextTemplates = templates.map((t) => t.id === id ? { ...def } : t);
        update({ templates: nextTemplates });
        setTplModal(null);
        save({ templates: nextTemplates }, { partial: true });
      }
      function deleteTpl(id) {
        const nextTemplates = templates.filter((t) => t.id !== id || t.builtin);
        update({ templates: nextTemplates });
        setTplModal(null);
        save({ templates: nextTemplates }, { partial: true });
      }
      async function runExternalProbe() {
        if (!settings || typeof testExternalAsr !== 'function') return;
        setProbeState({ loading: true, ok: null, message: '正在测试外部 ASR 连通性…' });
        try {
          const res = await testExternalAsr(settings);
          setProbeState({ loading: false, ok: true, message: `连接成功（协议：${res.protocol} · 耗时 ${res.latencyMs} ms）` });
        } catch (err) {
          setProbeState({ loading: false, ok: false, message: message(err) });
        }
      }

      return h('div', { className: 'mw-shell' }, h('aside', { className: 'mw-rail mw-settings-nav' },
        h('button', { type: 'button', className: 'mw-ghost mw-back-btn', 'aria-label': '返回会议助手',
          onClick: () => (dirty ? setLeaveConfirm(true) : close()), disabled: !!busy },
          h(Icon, { name: 'back', size: 14 }), '返回会议助手'),
        h('h2', null, '会议助手设置'),
        navItems.map(([id, label]) => button(label, { key: id, className: 'mw-settings-tab',
          'aria-current': stab === id ? 'page' : undefined, onClick: () => setStab(id) }))),
        h('section', { className: 'mw-stage mw-settings', 'aria-label': '会议助手设置' },
          h(Toast, { notice, onDismiss: onDismissNotice }),
          h('div', { className: 'mw-scroll' }, h('div', { className: 'mw-settings-inner' },
            h('header', { className: 'mw-header-row' }, h('div', null, h('h1', null, navItems.find(([id]) => id === stab)?.[1] ?? '转写与模型')),
              h('div', { className: 'mw-actions' },
                stab === 'templates' && h('button', { type: 'button', className: 'mw-accent', disabled: !settings || !!busy,
                  onClick: () => setTplModal({ id: null, name: '', trigger: '', prompt: '', builtin: false }) },
                  h(Icon, { name: 'plus', size: 13 }), '新建模板'),
                stab !== 'templates' && h('button', { type: 'button', className: 'mw-accent', 'aria-label': '保存设置',
                  onClick: () => save(), disabled: !settings || !!busy || (stab === 'glossary' && !glossaryCheck.ok) },
                  '保存设置', dirty && h('span', { className: 'mw-dirty-dot', 'aria-hidden': true })))),
          !settings ? (!notice && h('p', { className: 'mw-muted', role: 'status' }, '正在读取设置…')) : h('div', { className: 'mw-settings-cards' },
            stab === 'asr' && h('div', null,
              h('section', { className: 'mw-card' }, h('h2', null, '语音转写引擎（ASR）'),
                (() => {
                  const hostProviders = rows(config.asrProviders);
                  const senseVoiceEntry = hostProviders.find((entry) => entry.id === 'sensevoice-local');
                  const extraProviders = hostProviders.filter((entry) => entry.id !== 'sensevoice-local' && entry.id !== 'external-api');
                  const unknownSelected = settings.asrProvider && settings.asrProvider !== 'sensevoice-local'
                    && settings.asrProvider !== 'external-api' && !hostProviders.some(({ id }) => id === settings.asrProvider);
                  return h('label', null, '转写引擎', h('select', { name: 'asrProvider', value: settings.asrProvider ?? '', disabled: !!busy,
                    onChange: (event) => {
                      const next = event.currentTarget.value;
                      update(next === 'external-api' ? { asrProvider: next } : { asrProvider: next, allowAudioUpload: false });
                    } },
                    unknownSelected && h('option', { value: settings.asrProvider }, settings.asrProvider),
                    h('option', { key: 'sensevoice-local', value: 'sensevoice-local' }, senseVoiceEntry?.label || '本机 SenseVoice（DSH 内置）'),
                    extraProviders.map((entry) => h('option', { key: entry.id, value: entry.id }, entry.label || entry.id)),
                    h('option', { key: 'external-api', value: 'external-api' }, '外部 ASR API（OpenAI 兼容接口）')));
                })(),
                settings.asrProvider === 'external-api'
                  ? h('div', { className: 'mw-ext-asr' },
                    h('label', null, '协议模式', h('select', { name: 'externalAsrProtocol', value: settings.externalAsrProtocol || 'auto', disabled: !!busy,
                      onChange: (e) => { setProbeState(null); update({ externalAsrProtocol: e.currentTarget.value }); } },
                    h('option', { value: 'auto' }, '自动识别（推荐）'),
                    h('option', { value: 'openai-transcriptions' }, 'OpenAI Transcriptions'),
                    h('option', { value: 'openai-chat-audio' }, 'Chat Audio (input_audio)'))),
                    h('small', { className: 'mw-muted mw-field-hint' }, '自动模式：百炼 qwen-asr 走 Chat Audio，其余走 /audio/transcriptions。'),
                    h('label', null, 'API Base URL', h('input', { value: settings.externalAsrBaseUrl ?? '', disabled: !!busy,
                      placeholder: 'https://api.openai.com/v1', onChange: (e) => { setProbeState(null); update({ externalAsrBaseUrl: e.currentTarget.value }); } })),
                    h('label', null, 'API Key', h('div', { className: 'mw-secret-row' },
                      h('input', { type: showApiKey ? 'text' : 'password', value: settings.externalAsrApiKey ?? '', disabled: !!busy,
                        placeholder: 'sk-...', onChange: (e) => { setProbeState(null); update({ externalAsrApiKey: e.currentTarget.value }); } }),
                      h('button', { type: 'button', className: 'mw-ico-btn', 'aria-label': showApiKey ? '隐藏 API Key' : '显示 API Key',
                        title: showApiKey ? '隐藏' : '显示', onClick: () => setShowApiKey((v) => !v) },
                        h(Icon, { name: showApiKey ? 'eyeOff' : 'eye', size: 14 })))),
                    h('label', null, '模型名称', h('input', { value: settings.externalAsrModel ?? '', disabled: !!busy,
                      placeholder: 'whisper-1 / qwen3-asr-flash', onChange: (e) => { setProbeState(null); update({ externalAsrModel: e.currentTarget.value }); } })),
                    h('p', { className: 'mw-muted' }, '选择外部 ASR API 时，转写音频切片将发送至上述配置接口（保存时默认确认音频外发）。'),
                    h('div', { className: 'mw-actions' },
                      button(probeState?.loading ? '测试中…' : '测试连接', { disabled: !!busy || Boolean(probeState?.loading), onClick: runExternalProbe }),
                      probeState && h('span', { className: probeState.ok === true ? 'mw-val-bar ok' : probeState.ok === false ? 'mw-val-bar err' : 'mw-muted', role: 'status' }, probeState.message)))
                  : h('div', null,
                    rows(config.asrProviders).find((entry) => entry.id === settings.asrProvider)?.location !== 'host-local'
                      && settings.asrProvider !== 'sensevoice-local'
                      && consent('allowAudioUpload', '允许向外部转写服务上传原始音频'),
                    (() => {
                      const pluginManaged = speech?.source === 'plugin' || speech?.supported === true;
                      const readyNow = ['ready', 'standby'].includes(speech?.phase);
                      const downloading = isPreparingSpeech || ['preparing', 'downloading', 'extracting'].includes(speech?.phase);
                      const failed = ['failed', 'cancelled'].includes(speech?.phase);
                      const percent = Number.isFinite(speech?.percent) ? Math.max(0, Math.min(100, speech.percent)) : null;
                      const mb = (bytes) => (bytes / 1048576).toFixed(bytes >= 10485760 ? 0 : 1) + ' MB';
                      // The host reports the exact download size; fall back to the published bundle.
                      const totalBytes = Number(speech?.totalBytes) > 0 ? Number(speech.totalBytes) : 255748391;
                      return h('div', { className: 'mw-model' },
                        // Ready is a one-liner: there is nothing to do until the model goes missing.
                        readyNow && h('p', { className: 'mw-model-state is-ok', role: 'status' }, h('i', { className: 'mw-test-dot', 'aria-hidden': true }), '本机转写已就绪'),
                        downloading && h('div', { className: 'mw-model-progress', role: 'status' },
                          h('div', { className: 'mw-progress-track' + (percent == null ? ' is-indet' : '') },
                            h('div', { style: percent == null ? undefined : { width: Math.max(6, percent) + '%' } })),
                          h('span', { className: 'mw-muted' }, (SPEECH_PHASE_LABELS[speech?.phase] ?? '正在准备') + (percent != null ? ' ' + percent + '%' : '')
                            + (speech?.downloadedBytes > 0 && speech?.totalBytes > 0 ? ' · ' + mb(speech.downloadedBytes) + ' / ' + mb(speech.totalBytes) : '')),
                          typeof cancelPrepare === 'function' && button('取消', { className: 'mw-ghost', onClick: cancelPrepare, disabled: !!busy })),
                        !readyNow && !downloading && h('div', { className: 'mw-actions' },
                          button(failed ? (pluginManaged ? '重试下载' : '重试准备') : pluginManaged ? '下载模型（约 ' + mb(totalBytes) + '）' : '准备本机转写模型',
                            { className: 'mw-accent', onClick: () => prepare({ mirrorUrl }), disabled: !!busy }),
                          failed && h('span', { className: 'mw-muted', role: 'status' },
                            SPEECH_REASON_LABELS[speech.reason] || SPEECH_PHASE_LABELS[speech.phase] || '')),
                        failed && !speechError && h('p', { className: 'mw-error', role: 'alert' },
                          '本机转写模型准备未完成，请检查网络或磁盘空间后重试，或切换至「外部 ASR API」。'),
                        speech?.phase === 'unavailable' && h('p', { className: 'mw-muted', role: 'status' },
                          '当前宿主未启用本机语音服务，可切换至「外部 ASR API」使用。'),
                        pluginManaged && h('details', { className: 'mw-more-settings' },
                          h('summary', null, '更多'),
                          h('div', { className: 'mw-more-body' },
                            readyNow && h('div', { className: 'mw-actions' },
                              button('重新下载', { onClick: () => prepare({ mirrorUrl }), disabled: !!busy }),
                              h('span', { className: 'mw-muted' }, '模型损坏或版本更新时使用')),
                            h('label', null, '自定义模型镜像 URL（可选）',
                              h('input', { value: mirrorUrl, disabled: !!busy || downloading, placeholder: 'https://modelscope.cn/...', onChange: (e) => setMirrorUrl(e.currentTarget.value) })),
                            h('label', null, '本地模型压缩包或目录路径', h('div', { className: 'mw-actions' },
                              h('input', { value: localModelPath, disabled: !!busy || downloading, style: { flex: 1 },
                                placeholder: 'C:\\path\\to\\sensevoice-local', onChange: (e) => setLocalModelPath(e.currentTarget.value) }),
                              button('从本地路径导入', { disabled: !!busy || downloading || !localModelPath.trim(),
                                onClick: () => prepare({ localPath: localModelPath }) }))))));
                    })(),
                    speechError && h('p', { className: 'mw-error', role: 'alert' }, speechError))),
              h('section', { className: 'mw-card' }, h('h2', null, '会后自动总结模型'),
                h('p', { className: 'mw-muted' }, '会后生成纪要时使用的模型。'),
                h('label', null, '会后默认总结模型', h('select', { name: 'summaryModel', value: String(modelIndex), disabled: !!busy,
                  onChange: (event) => {
                    const model = options[Number(event.currentTarget.value)];
                    update({ summaryProvider: model?.provider ?? '', summaryModel: model?.model ?? '' });
                  } }, h('option', { value: '-1' }, settings.summaryModel ? settings.summaryModel + '（不可用）' : '请选择总结模型'),
                  options.map((entry, index) => h('option', { key: entry.provider + '/' + entry.model, value: String(index) }, entry.label || entry.model)))),
                consent('allowTranscriptUpload', '允许向总结模型上传转写原文'),
                settings.summaryModel && !settings.allowTranscriptUpload && h('p', { className: 'mw-chip warn', role: 'status' },
                  '已选择总结模型，但未勾选「允许向总结模型上传转写原文」，会后将仅保留本地转写。'))),
            stab === 'audio' && h(AudioDeviceSettings, { key: 'audio', settings, update, busy, listDevices: listAudioDevices, testDevices: testAudioDevices, cancelTest: cancelAudioTest, recordingActive, onLocalNotice }),
            stab === 'glossary' && h('div', null,
              h('section', { className: 'mw-card' }, h('h2', null, '常用关键人名单'),
                h('p', { className: 'mw-muted' }, '在原地补全「待确认」或备注说话人时提供一键候选。'),
                h('div', { className: 'mw-chips' }, people.length ? people.map((p) => h('span', { key: p.name, className: 'mw-chip' },
                  p.name + (p.role ? ' · ' + p.role : ''),
                  h('button', { type: 'button', className: 'mw-chip-del', 'aria-label': '移除 ' + p.name, onClick: () => removePerson(p.name) },
                    h(Icon, { name: 'close', size: 11 }))))
                  : h('span', { className: 'mw-muted' }, '暂未添加常用关键人。')),
                h('div', { className: 'mw-people-add' },
                  h('input', { value: personName, placeholder: '姓名', onChange: (e) => setPersonName(e.currentTarget.value),
                    onKeyDown: (e) => { if (e.key === 'Enter') addPerson(); } }),
                  h('input', { value: personRole, placeholder: '角色备注（如：数据团队）', onChange: (e) => setPersonRole(e.currentTarget.value),
                    onKeyDown: (e) => { if (e.key === 'Enter') addPerson(); } }),
                  button('添加', { disabled: !personName.trim() || !!busy, onClick: addPerson }))),
              h('section', { className: 'mw-card' }, h('h2', null, '项目术语热词表'),
                h('p', { className: 'mw-muted' }, '每行使用唯一分隔符 =>（如 规范词 => 别名1, 别名2）。留空则沿用默认 contracts/glossary.txt。'),
                h('textarea', { rows: 6, className: 'mw-text', 'aria-label': '项目术语热词表', value: settings.glossaryText ?? '',
                  placeholder: 'DSH => DeepSeek Harness, dsh\nBRD => 商业需求文档, brd',
                  onChange: (e) => update({ glossaryText: e.currentTarget.value }) }),
                h('div', { className: 'mw-val-bar ' + (glossaryCheck.ok ? 'ok' : 'err') },
                  h('span', null, glossaryCheck.ok ? (glossaryCheck.count ? `语法校验通过（${glossaryCheck.count} 条映射）` : '当前为空（使用默认 contracts/glossary.txt）') : glossaryCheck.error)))),
            stab === 'templates' && h('div', null,
              templates.map((t) => h('section', { key: t.id, className: 'mw-card mw-row mw-tpl-card' },
                h('div', null,
                  h('div', { className: 'mw-tpl-head' },
                    h('strong', null, t.name),
                    h('span', { className: 'mw-chip' }, t.isDefaultFallback ? '默认兜底' : t.builtin ? '内置' : '自定义')),
                  h('div', { className: 'mw-muted' }, t.trigger)),
                button('编辑', { disabled: !!busy, onClick: () => setTplModal({ ...t }) })))),
            stab === 'teams' && h('div', null,
              h('section', { className: 'mw-card' }, h('h2', null, 'Microsoft Teams 开会提醒'),
                h('p', { className: 'mw-muted' }, '后台轻量检测 Teams 进入通话状态时，通过右下角悬浮微球弹出确认气泡；仅在你点击确认后开启双轨录音，绝不自动偷录。'),
                consent('teamsReminder', '开启 Teams 开会提醒'),
                h('small', { className: 'mw-muted mw-field-hint' }, '仅在本机只读探测音频会话，不读屏、不读会议标题。'),
                teamsStatus && h('div', { className: 'mw-val-bar ' + (teamsStatus.fault ? 'err' : teamsStatus.supported ? 'ok' : ''), role: 'status' },
                  h('span', null, teamsStatus.fault ? (teamsStatus.lastError || 'Teams 探测子进程异常暂停，请重新勾选开关重试。')
                    : !teamsStatus.supported ? '当前非 Windows 平台，Teams 只读探测未启用。'
                      : teamsStatus.enabled ? 'Teams 只读探测运行中。' : 'Teams 开会提醒已关闭。'))),
              h('section', { className: 'mw-card' }, h('h2', null, '录音前确认提示'),
                h('label', { className: 'mw-consent' },
                  h('input', {
                    type: 'checkbox', checked: confirmBeforeRecord, onChange: (event) => {
                      const checked = event.currentTarget.checked;
                      setConfirmBeforeRecord(checked);
                      try {
                        if (typeof localStorage !== 'undefined') {
                          if (checked) localStorage.removeItem('mw.skipStartConfirm');
                          else localStorage.setItem('mw.skipStartConfirm', '1');
                        }
                      } catch {}
                      onLocalNotice?.(checked ? '已开启录音前确认提示。' : '已跳过常规开始录音确认提示（Teams 提醒仍需确认）。', 'info');
                    },
                  }),
                  '开始录音前提示确认与会者同意与系统声音范围'),
                h('small', { className: 'mw-muted mw-field-hint' }, '此前勾选「下次不再提示」后，可在此随时恢复。'))),
            leaveConfirm && h('div', { className: 'mw-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': '未保存设置提醒' },
              h('div', { className: 'mw-modal-box' },
                h('strong', null, '有未保存的设置更改'),
                h('p', null, '离开设置页将丢失当前未保存的修改，是否确定离开？'),
                h('div', { className: 'mw-modal-actions' },
                  button('继续编辑', { onClick: () => setLeaveConfirm(false) }),
                  button('放弃更改并离开', { className: 'mw-danger', onClick: () => { setLeaveConfirm(false); close(); } })))),
            tplModal && h('div', { className: 'mw-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': tplModal.id ? '编辑纪要模板' : '新建自定义纪要模板' },
              h('div', { className: 'mw-modal-box' },
                h('strong', null, tplModal.id ? '编辑纪要模板' : '新建自定义纪要模板'),
                h('label', null, '模板名称', h('input', { value: tplModal.name, onChange: (e) => setTplModal({ ...tplModal, name: e.currentTarget.value }) })),
                h('label', null, '适用触发描述', h('input', { value: tplModal.trigger, onChange: (e) => setTplModal({ ...tplModal, trigger: e.currentTarget.value }) })),
                h('label', null, '总结提示词', h('textarea', { rows: 4, value: tplModal.prompt, onChange: (e) => setTplModal({ ...tplModal, prompt: e.currentTarget.value }) })),
                h('div', { className: 'mw-modal-actions' },
                  tplModal.id && tplModal.builtin && button('恢复默认', { onClick: () => resetTpl(tplModal.id) }),
                  tplModal.id && !tplModal.builtin && button('删除', { className: 'mw-danger', onClick: () => deleteTpl(tplModal.id) }),
                  button('取消', { onClick: () => setTplModal(null) }),
                  button('保存模板', { className: 'mw-accent', disabled: !tplModal.name.trim() || !tplModal.trigger.trim(), onClick: saveTplForm })))))))));
    }

    function escHtml(value) {
      return text(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    // Preserve clock times in the body. Only remove recording cues at line boundaries.
    function minuteLine(value) {
      return text(value).trim().replace(/^\s*(?:[-•*]\s+|\d+[.)、]\s+)/, '')
        .replace(/^\s*(?:[\[【（(](?:\d+:)?\d+:[0-5]\d(?:\s*[-–—~至]\s*(?:\d+:)?\d+:[0-5]\d)?[\]】）)]|(?:00|2[4-9]|[3-9]\d|\d+:[0-5]\d):[0-5]\d(?=\s))\s*/, '')
        .replace(/[\[【（(](?:\d+:)?\d+:[0-5]\d(?:\s*[-–—~至]\s*(?:\d+:)?\d+:[0-5]\d)?[\]】）)]$/, '')
        .replace(/\*\*([^*\n]+)\*\*/g, '$1').trim();
    }
    function minuteView(artifact) {
      const questions = [], review = [];
      for (const q of rows(artifact.open_questions)) {
        if (q.question === '会议类型待确认' && q.context === '暂使用通用纪要。') continue;
        const question = minuteLine(q.question);
        const context = minuteLine(q.context);
        if (q.review_only || /^(?:决策证据待核|待办证据待核|未明确确认的候选决策|手记中的疑问或待确认内容不能升格|原文含未确认或建议性表述)/.test(context)) {
          review.push({ question, context: /证据待核/.test(context) ? '请核对原文。' : '尚未明确确认。' });
        } else if (question) questions.push({ ...q, question, context });
      }
      const decisions = rows(artifact.decisions).map(d => ({ ...d, statement: minuteLine(d.statement) }));
      const actions = rows(artifact.action_items).map(a => ({ ...a, task: minuteLine(a.task) }));
      const key = s => s.replace(/[。.!！\s]+$/, '');
      const alreadyListed = new Set([...review.map(q => q.question), ...decisions.map(d => d.statement), ...actions.map(a => a.task)].map(key));
      const summaries = [...new Set(rows(artifact.executive_summary).map(minuteLine)
        .filter(s => s && !alreadyListed.has(key(s))))];
      return { summaries, decisions, actions, questions, review };
    }
    function shareSections(view) {
      return [
        ['会议要点', view.summaries],
        ['决策', view.decisions.map(d => d.statement)],
        ['行动项', view.actions.map(a => a.task + '（负责人：' + (a.owner || '待确认') + '；截止：' + (a.due_date || '待确认') + '）')],
        ['未决问题', view.questions.map(q => q.context ? q.question + ' — ' + q.context : q.question)],
      ].filter(([, values]) => values.length);
    }
    function buildCleanOutputs(artifact) {
      const view = minuteView(artifact);
      const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#14171f;line-height:1.65;">`
        + `<h2 style="margin:0 0 12px;font-size:17px;">${escHtml(artifact.title || '会议纪要')}</h2>`
        + shareSections(view).map(([name, values]) => `<h3 style="margin:12px 0 6px;font-size:14px;">${name}</h3>`
          + (name === '行动项' ? `<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:10px;"><thead><tr style="background:#f4f6fa;text-align:left;"><th style="padding:6px 9px;border:1px solid #e2e8f0;">事项</th><th style="padding:6px 9px;border:1px solid #e2e8f0;">负责人</th><th style="padding:6px 9px;border:1px solid #e2e8f0;">截止日期</th></tr></thead><tbody>${view.actions.map((a) => `<tr><td style="padding:6px 9px;border:1px solid #e2e8f0;">${escHtml(a.task)}</td><td style="padding:6px 9px;border:1px solid #e2e8f0;">${escHtml(a.owner || '待确认')}</td><td style="padding:6px 9px;border:1px solid #e2e8f0;">${escHtml(a.due_date || '待确认')}</td></tr>`).join('')}</tbody></table></div>`
            : `<ul style="margin:0 0 10px;padding-left:20px;">${values.map(s => `<li>${escHtml(s)}</li>`).join('')}</ul>`)).join('')
        + '</div>';
      return { html, plain: cleanMinutes(artifact) };
    }
    function cleanMinutes(artifact) {
      return [artifact.title, ...shareSections(minuteView(artifact)).map(([name, values]) =>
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
    // Root overlay is in-app only with fixed viewport positioning so route switches never clip controls.
    const OVERLAY_CSS = String.raw`
      aside.mw-float{position:fixed;right:max(26px,env(safe-area-inset-right));bottom:max(26px,env(safe-area-inset-bottom));z-index:80;
        display:flex;flex-direction:column;align-items:flex-end;gap:10px;max-width:calc(100vw - 24px);pointer-events:none;
        color:#14171f;color-scheme:light;font:13px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;
        --mw-tone:#5d6779;--mw-line:#d7dde8;--mw-tint:rgba(255,255,255,.97);-webkit-font-smoothing:antialiased}
      .mw-float *{box-sizing:border-box}
      .mw-float .mw-orb,.mw-float .mw-bar,.mw-float .mw-pad-float,.mw-float .mw-orb-bubble,.mw-float .mw-modal-mask{pointer-events:auto}
      .mw-float .mw-ico{flex:none;display:inline-block;vertical-align:middle}
      .mw-orb-dock{display:flex;align-items:center;justify-content:flex-end;gap:8px;max-width:100%}
      .mw-float button{font:inherit;font-weight:500;color:inherit;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px;
        transition:background .15s ease,border-color .15s ease,color .15s ease,box-shadow .15s ease}
      .mw-float button:disabled{opacity:.5;cursor:not-allowed}
      .mw-float button:focus-visible{outline:2px solid #4d6bfe;outline-offset:2px}
      .mw-float[data-status=recording],.mw-float[data-status=starting]{--mw-tone:#e11d48;--mw-line:rgba(225,29,72,.34)}
      .mw-float[data-status=paused]{--mw-tone:#b45309;--mw-line:#f3cf84;--mw-tint:#fffdf6}
      .mw-float[data-status=error]{--mw-tone:#e11d48;--mw-line:#fecdd3;--mw-tint:#fff5f6}
      .mw-float .mw-orb-dot{width:8px;height:8px;border-radius:50%;background:var(--mw-tone);flex:none}
      .mw-float .mw-clock{font-family:Consolas,"Cascadia Mono","JetBrains Mono",ui-monospace,Menlo,monospace;font-variant-numeric:tabular-nums}
      .mw-float .mw-orb{flex:none;height:52px;min-width:52px;padding:0;border-radius:999px;border:1px solid var(--mw-line);position:relative;
        background:var(--mw-tint);backdrop-filter:blur(14px);box-shadow:0 8px 24px rgba(15,23,42,.10),0 1px 3px rgba(15,23,42,.05);color:#5d6779;line-height:1}
      .mw-float .mw-orb.is-timer{height:40px;min-width:0;padding:0 14px 0 12px;color:#14171f}
      .mw-float .mw-orb.is-error{color:#e11d48}
      .mw-orb strong{font-size:18px;font-weight:600}
      .mw-float .mw-orb:not(.is-timer):hover{border-color:#4d6bfe;box-shadow:0 10px 28px rgba(15,23,42,.14)}
      .mw-float .mw-orb.is-timer:hover{box-shadow:0 10px 28px rgba(15,23,42,.16)}
      .mw-orb.is-live .mw-orb-dot{animation:mw-breathe 1.6s ease-in-out infinite}
      .mw-orb.is-busy .mw-orb-dot{animation:mw-blink 1s ease-in-out infinite}
      .mw-orb-time{font-family:Consolas,"Cascadia Mono","JetBrains Mono",ui-monospace,Menlo,monospace;font-size:13.5px;font-weight:600;font-variant-numeric:tabular-nums}
      .mw-orb.is-ping{animation:mw-sonar 2s ease-out infinite}
      .mw-orb-badge{position:absolute;top:-3px;right:-3px;width:12px;height:12px;border-radius:50%;background:#e11d48;border:2px solid #fff}
      .mw-orb-badge.is-warn{background:#d97706}
      .mw-orb-note-dot{position:absolute;top:-2px;right:-2px;width:11px;height:11px;border-radius:50%;background:#4d6bfe;border:2px solid #fff}
      @keyframes mw-sonar{0%{box-shadow:0 0 0 0 rgba(77,107,254,.3),0 8px 24px rgba(15,23,42,.10)}70%{box-shadow:0 0 0 10px rgba(77,107,254,0),0 8px 24px rgba(15,23,42,.10)}100%{box-shadow:0 0 0 0 rgba(77,107,254,0),0 8px 24px rgba(15,23,42,.10)}}
      @keyframes mw-breathe{0%,100%{box-shadow:0 0 0 0 rgba(225,29,72,.30)}55%{box-shadow:0 0 0 5px rgba(225,29,72,0)}}
      @keyframes mw-blink{50%{opacity:.25}}
      @keyframes mw-pop{from{opacity:0;transform:scale(.94)}to{opacity:1;transform:none}}
      .mw-float .mw-bar{width:max-content;max-width:100%;border:1px solid #e2e7f0;border-radius:999px;background:var(--mw-tint);backdrop-filter:blur(16px);
        box-shadow:0 12px 32px rgba(15,23,42,.12),0 2px 6px rgba(15,23,42,.04);overflow:hidden;animation:mw-pop .18s ease}
      .mw-float .mw-bar.has-notice{border-radius:22px}
      .mw-bar[hidden]{display:none}
      .mw-bar-row{display:flex;align-items:center;gap:2px;min-height:44px;padding:0 6px 0 14px;white-space:nowrap}
      .mw-bar-status,.mw-bar-label{display:inline-flex;align-items:center;gap:8px;margin-right:6px;color:var(--mw-tone);font-weight:600;font-size:12.5px}
      .mw-bar-sep{width:1px;height:18px;background:#e8ecf2;margin:0 8px 0 4px;flex:none}
      .mw-float .mw-orb-btn{width:30px;height:30px;padding:0;border-radius:50%;border:1px solid transparent;background:transparent;color:#4b5563;flex:none}
      .mw-float .mw-orb-btn:not(:disabled):hover{background:#f1f4f9;color:#14171f}
      .mw-float .mw-orb-btn.mw-stop{color:#e11d48;background:#fff1f2;border-color:#fecdd3}
      .mw-float .mw-orb-btn.mw-stop:not(:disabled):hover{background:#ffe4e6;border-color:#fda4af}
      .mw-float .mw-orb-primary{height:32px;padding:0 14px 0 12px;border-radius:999px;border:1px solid #14171f;background:#14171f;color:#fff;font-size:12.5px;flex:none}
      .mw-float .mw-orb-primary:not(:disabled):hover{background:#272c38;border-color:#272c38}
      .mw-bar-notice{display:grid;gap:4px;padding:8px 14px;border-top:1px solid #fecdd3;background:#fff1f2;color:#be123c;font-size:12px;line-height:1.5}
      .mw-bar-notice.is-warn{border-top-color:#fde68a;background:#fffbeb;color:#b45309}
      .mw-bar-notice button{justify-self:start;padding:2px 9px;border-radius:999px;border:1px solid currentColor;background:transparent;color:inherit;font-size:11.5px}
      .mw-telemetry{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
      .mw-vol-wrap{display:inline-flex;align-items:center;gap:3px}.mw-vol-label{font-size:10.5px;color:#5d6779}
      .mw-vol-meter{display:inline-flex;align-items:center;gap:2px;height:14px;padding:0 2px}
      .mw-vol-meter i{width:2.5px;height:4px;border-radius:2px;background:currentColor;opacity:.45}
      .mw-vol-meter.is-live i{opacity:1;animation:mw-wave .75s ease-in-out infinite alternate}
      .mw-vol-meter.is-metered i{opacity:.28;animation:none;height:5px}
      .mw-vol-meter.is-metered i.is-on{opacity:1;height:12px}
      .mw-vol-meter.is-live i:nth-child(2){height:10px;animation-delay:.12s}
      .mw-vol-meter.is-live i:nth-child(3){height:14px;animation-delay:.24s}
      .mw-vol-meter.is-live i:nth-child(4){height:9px;animation-delay:.36s}
      .mw-vol-meter.is-live i:nth-child(5){height:6px;animation-delay:.48s}
      @keyframes mw-wave{from{transform:scaleY(.5)}to{transform:scaleY(1)}}
      .mw-disk-badge{font-size:10.5px;padding:1px 5px;border-radius:5px;background:#f4f6fa;color:#5d6779;border:1px solid #e8ecf2}
      .mw-disk-badge.is-warn{background:#fffbeb;color:#b45309;border-color:#fde68a}
      .mw-disk-badge.is-crit{background:#fff1f2;color:#e11d48;border-color:#fecdd3}
      .mw-float .mw-chip{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:11px;font-weight:500;border:1px solid #e8ecf2;background:#f4f6fa;color:#5d6779}
      .mw-float .mw-chip.warn{color:#b45309;border-color:#fde68a;background:#fffbeb}
      .mw-orb-bubble{display:grid;gap:8px;padding:11px 13px;border-radius:16px;min-width:250px;max-width:min(340px,calc(100vw - 32px));
        border:1px solid #e2e7f0;background:rgba(255,255,255,.98);backdrop-filter:blur(16px);box-shadow:0 12px 32px rgba(15,23,42,.11),0 2px 6px rgba(15,23,42,.04);font-size:12.5px;animation:mw-pop .18s ease}
      .mw-bubble-head{display:flex;align-items:center;gap:7px}.mw-bubble-title{flex:1;min-width:0;font-weight:500;color:#14171f;line-height:1.4}
      .mw-bubble-dot{width:7px;height:7px;border-radius:50%;background:#4d6bfe;flex:none}.mw-bubble-dot.is-ready{background:#15803d}
      .mw-bubble-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .mw-orb-bubble button{border-radius:8px;border:1px solid #e8ecf2;background:#fff;padding:4px 10px;font-size:12px}
      .mw-orb-bubble .mw-ghost{border-color:transparent;background:transparent;color:#4b5563;padding:4px 7px}.mw-orb-bubble .mw-ghost:hover{background:#f4f6fa;color:#14171f}
      .mw-float .mw-accent{background:#4d6bfe;color:#fff;border-color:#4d6bfe}
      .mw-float .mw-accent:not(:disabled):hover{background:#3b58ee;border-color:#3b58ee}
      .mw-float .mw-ico-btn{width:24px;height:24px;padding:0;border-radius:6px;border-color:transparent;background:transparent;color:#8b94a5}
      .mw-float .mw-ico-btn:not(:disabled):hover{background:#f4f6fa;color:#14171f}
      .mw-pad-float{position:relative;width:368px;height:388px;min-width:300px;min-height:240px;max-width:min(580px,calc(100vw - 24px));max-height:min(78vh,calc(100dvh - 100px));
        overflow:hidden;border:1px solid #e2e7f0;border-radius:18px;background:var(--mw-tint);backdrop-filter:blur(18px);box-shadow:0 16px 40px rgba(15,23,42,.14),0 2px 6px rgba(15,23,42,.05);padding:0;display:flex;flex-direction:column;animation:mw-pop .18s ease}
      .mw-pad-float.is-detached{position:fixed;z-index:86;max-height:min(78vh,calc(100dvh - 24px))}
      .mw-pad-resize{position:absolute;z-index:2}
      .mw-pad-resize-n{top:0;left:14px;right:14px;height:5px;cursor:ns-resize}
      .mw-pad-resize-s{bottom:0;left:14px;right:14px;height:5px;cursor:ns-resize}
      .mw-pad-resize-w{top:14px;bottom:14px;left:0;width:5px;cursor:ew-resize}
      .mw-pad-resize-se{right:0;bottom:0;width:14px;height:14px;cursor:nwse-resize}
      .mw-pad-head{flex:none;display:flex;align-items:center;gap:8px;cursor:grab;user-select:none;padding:7px 7px 7px 14px;border-bottom:1px solid #e8ecf2}
      .mw-pad-title{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
      .mw-pad-title .mw-clock{color:var(--mw-tone);font-weight:600}
      .mw-pad-head-actions{display:flex;align-items:center;gap:2px;flex:none}
      .mw-pad-float .mw-bar-notice{border-top:0;border-bottom:1px solid #fecdd3;max-width:none}
      .mw-pad-float .mw-bar-notice.is-warn{border-bottom-color:#fde68a}
      .mw-pad-float .mw-notes{flex:1;min-height:0;display:flex;flex-direction:column;border:0;background:transparent;margin:0;border-radius:0}
      .mw-pad-float .mw-notes ul{flex:1;min-height:0;list-style:none;margin:0;padding:6px 12px;overflow-y:auto}
      .mw-pad-float .mw-notes li{display:flex;align-items:flex-start;gap:8px;padding:8px 0;border-bottom:1px solid #f1f4f9}
      .mw-pad-float .mw-notes li:last-child{border-bottom:0}
      .mw-pad-float .mw-note-empty{flex:1;margin:0;padding:34px 12px;text-align:center;color:#8b94a5;font-size:12px}
      .mw-pad-float .mw-note-text{flex:1;min-width:0;cursor:text;white-space:pre-wrap;word-break:break-word;line-height:1.55}
      .mw-pad-float .mw-note-inline{flex:1;min-width:0}
      .mw-pad-float .mw-note-inline textarea{width:100%;border:1px solid #4d6bfe;border-radius:6px;padding:3px 6px;font:inherit;resize:none;outline:none}
      .mw-pad-float .mw-note-del{border:0!important;background:transparent!important;color:#8b94a5!important;padding:2px!important;opacity:0;transition:opacity .15s ease,color .15s ease}
      .mw-pad-float .mw-notes li:hover .mw-note-del,.mw-pad-float .mw-notes li:focus-within .mw-note-del,.mw-pad-float .mw-note-del:focus-visible{opacity:1}
      .mw-pad-float .mw-note-del:hover{color:#e11d48!important}
      .mw-pad-float .mw-note-form{flex:none;padding:8px 10px 7px;background:#fafbfd;border-top:1px solid #e8ecf2}
      .mw-pad-float .mw-note-input-row{display:flex;align-items:flex-end;gap:7px;background:#fff;border:1px solid #e8ecf2;border-radius:10px;padding:6px 7px 6px 10px}
      .mw-pad-float .mw-note-input-row:focus-within{border-color:#4d6bfe}
      .mw-pad-float .mw-note-input-row textarea{flex:1;border:0;outline:none;resize:none;background:transparent;font:inherit;line-height:1.5;min-height:22px;max-height:84px;padding:2px 0}
      .mw-pad-float .mw-note-send{width:26px;height:26px;padding:0;border-radius:7px;border:0;background:#4d6bfe;color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none}
      .mw-pad-float .mw-note-send:not(:disabled):hover{background:#3b58ee}
      .mw-note-hint{margin-top:5px;text-align:right;font-size:11px;color:#8b94a5}
      .mw-modal-mask{position:fixed;inset:0;z-index:90;background:rgba(15,23,42,.24);backdrop-filter:blur(3px);display:grid;place-items:center;padding:16px}
      .mw-modal-box{width:min(440px,100%);background:#fff;border:1px solid #e8ecf2;border-radius:14px;padding:20px 22px;box-shadow:0 18px 44px rgba(15,23,42,.16);display:grid;gap:12px}
      .mw-modal-box strong{font-size:15px;font-weight:600;color:#14171f}.mw-modal-box p{margin:0;color:#4b5563;line-height:1.6}
      .mw-pad-float button,.mw-modal-box button{border-radius:8px;border:1px solid #e8ecf2;background:#fff;color:#14171f;padding:5px 10px;white-space:nowrap;font-size:12px}
      .mw-pad-float button:not(:disabled):hover,.mw-modal-box button:not(:disabled):hover{background:#f4f6fa;border-color:#d7dde8}
      .mw-modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:2px}
      .mw-float .mw-primary{background:#14171f;color:#fff;border-color:#14171f}
      .mw-float .mw-primary:not(:disabled):hover{background:#272c38;border-color:#272c38}
      .mw-float .mw-danger{color:#e11d48;background:#fff1f2;border-color:#fecdd3}
      .mw-float .mw-danger:not(:disabled):hover{background:#ffe4e6;border-color:#fda4af}
      .mw-float .mw-modal-actions .mw-danger{color:#fff;background:#e11d48;border-color:#e11d48}
      .mw-float .mw-modal-actions .mw-danger:not(:disabled):hover{background:#be123c;border-color:#be123c}
      .mw-consent{display:flex;align-items:center;gap:7px;font-size:12.5px;color:#4b5563}
      .mw-float.is-pip .mw-bar{border-radius:22px}
      .mw-float.is-pip .mw-bar-row{justify-content:center;min-height:100%}
      @media(prefers-reduced-motion:reduce){.mw-orb.is-live .mw-orb-dot,.mw-orb.is-busy .mw-orb-dot,.mw-orb.is-ping,.mw-bar,.mw-pad-float,.mw-orb-bubble,.mw-vol-meter.is-live i{animation:none}}
    `;

    // Scope the prototype's light palette and size rules to the global main panel.
    const CSS = String.raw`
      .mw-root{--border:#e8ecf2;--border-strong:#d7dde8;--ink:#14171f;--ink-secondary:#4b5563;--muted:#8b94a5;--accent:#4d6bfe;--accent-hover:#3b58ee;--accent-soft:#eef2ff;--accent-border:#d4deff;--rail:#fafbfd;--soft:#f4f6fa;--hover:#eef1f6;--crimson:#e11d48;--crimson-soft:#fff1f2;--crimson-border:#fecdd3;--amber:#b45309;--amber-soft:#fffbeb;--amber-border:#fde68a;--emerald:#15803d;--emerald-soft:#f0fdf4;--emerald-border:#bbf7d0;
        color-scheme:light;color:var(--ink);background:#fff;font:14px/1.55 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;
        width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;position:relative;container:meeting-main/inline-size;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
      .mw-root *{box-sizing:border-box}.mw-root h1,.mw-root h2,.mw-root strong{color:var(--ink)}.mw-root .mw-ico{flex:none;display:inline-block;vertical-align:middle}
      .mw-root h1{font-size:20px;font-weight:600;letter-spacing:-0.02em;line-height:1.3;margin:0 0 4px}.mw-root h2{font-size:15px;font-weight:600;margin:0 0 6px}
      .mw-root button,.mw-root textarea,.mw-root input,.mw-root select{font:inherit;color:inherit}.mw-root button{cursor:pointer}
      .mw-root button{background:#fff;border:1px solid var(--border);border-radius:8px;padding:5px 10px;font-size:12.5px;font-weight:500;display:inline-flex;align-items:center;justify-content:center;gap:5px;transition:background .15s ease,border-color .15s ease,color .15s ease,box-shadow .15s ease}
      .mw-root button:not(:disabled):hover{background:var(--soft);border-color:var(--border-strong)}.mw-root button:disabled{opacity:.48;cursor:not-allowed}
      .mw-root :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
      .mw-root button.mw-primary{color:#fff;background:var(--ink);border-color:var(--ink)}
      .mw-root button.mw-primary:hover:not(:disabled){background:#272c38;border-color:#272c38}
      .mw-root button.mw-accent{background:var(--accent);border-color:var(--accent);color:#fff}
      .mw-root button.mw-accent:hover:not(:disabled){background:var(--accent-hover);border-color:var(--accent-hover)}
      .mw-root button.mw-danger{color:var(--crimson);background:var(--crimson-soft);border-color:var(--crimson-border)}
      .mw-root button.mw-danger:hover:not(:disabled){background:#ffe4e6;border-color:#fda4af}
      .mw-root .mw-modal-actions button.mw-danger{color:#fff;background:var(--crimson);border-color:var(--crimson)}
      .mw-root .mw-modal-actions button.mw-danger:hover:not(:disabled){background:#be123c;border-color:#be123c}
      .mw-root button.mw-ghost{background:transparent;border-color:transparent;color:var(--ink-secondary)}
      .mw-root button.mw-ghost:hover:not(:disabled){background:var(--soft);border-color:transparent;color:var(--ink)}
      .mw-root button.mw-ico-btn{width:30px;height:30px;padding:0;border-radius:8px;border-color:transparent;background:transparent;color:var(--ink-secondary)}
      .mw-root button.mw-ico-btn:hover:not(:disabled){background:var(--soft);border-color:transparent;color:var(--ink)}
      .mw-root textarea,.mw-root input[type=search],.mw-root input[type=password],.mw-root input[type=text],.mw-root input:not([type]),.mw-root select{border:1px solid var(--border);background:#fff;border-radius:8px;padding:6px 10px;font-size:13px;transition:border-color .15s ease,box-shadow .15s ease}
      .mw-root textarea:focus,.mw-root input[type=search]:focus,.mw-root input[type=password]:focus,.mw-root input[type=text]:focus,.mw-root input:not([type]):focus,.mw-root select:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(77,107,254,.10)}
      .mw-root input[type=checkbox]{accent-color:var(--accent)}.mw-root textarea{width:100%;resize:vertical;display:block}
      .mw-shell,.mw-detail-wrap{display:flex;height:100%;min-height:0;min-width:0}.mw-detail-wrap{flex:1;position:relative}
      .mw-rail{width:264px;flex:none;min-height:0;background:var(--rail);border-right:1px solid var(--border);display:flex;flex-direction:column}
      .mw-rail-head{display:grid;gap:10px;padding:16px 14px 10px;border-bottom:1px solid transparent}.mw-rail-head h2{margin:0;font-size:14.5px;white-space:nowrap}
      .mw-row,.mw-header-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
      .mw-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.mw-actions button{white-space:nowrap}
      .mw-import-btn{position:relative;overflow:hidden;padding:4px 9px!important;font-size:12px!important}
      .mw-import-btn[style*="--mw-pct"]{background:linear-gradient(90deg,var(--accent-soft) var(--mw-pct),#fff var(--mw-pct));border-color:var(--accent-border);color:var(--accent)}
      .mw-record{height:36px;width:100%}.mw-recording{background:#fff;border:1px solid var(--crimson-border);border-radius:10px;padding:9px 10px;color:var(--crimson);display:grid;gap:7px;box-shadow:0 2px 8px rgba(225,29,72,.05)}
      .mw-recording[data-status=paused]{border-color:var(--amber-border);color:var(--amber);box-shadow:0 2px 8px rgba(180,83,9,.05)}
      .mw-rec-status-btn{border:0!important;background:transparent!important;padding:0!important;color:inherit;font-weight:600;font-size:12.5px}
      .mw-rec-dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}
      .mw-rec-note-btn{padding:2px 7px!important;font-size:11.5px!important;border-radius:6px!important}
      .mw-recording .mw-actions button{flex:1;padding:4px 8px;font-size:12px}
      .mw-clock,.mw-stamp{font-family:Consolas,"Cascadia Mono","JetBrains Mono",ui-monospace,Menlo,monospace;font-variant-numeric:tabular-nums}
      .mw-search-wrap{position:relative;display:flex;align-items:center}
      .mw-search-wrap .mw-ico{position:absolute;left:9px;color:var(--muted);pointer-events:none}
      .mw-search-wrap .mw-search{width:100%;min-width:0;padding-left:28px;background:#fff;font-size:12.5px;height:32px}
      .mw-search{width:100%;min-width:0}
      .mw-dates{display:flex;gap:2px;background:var(--soft);border-radius:8px;padding:2.5px}
      .mw-dates button{flex:1;border:0;color:var(--muted);background:transparent;padding:3px 2px;border-radius:6px;font-size:11.5px;white-space:nowrap;font-weight:500}
      .mw-dates button:hover:not(:disabled){background:rgba(255,255,255,.55);color:var(--ink-secondary)}
      .mw-dates button[aria-pressed=true]{color:var(--ink);background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.06)}
      .mw-root .mw-history,.mw-root .mw-notes ul{list-style:none;margin:0;padding:4px 10px 14px;overflow:auto;min-height:0}
      .mw-group-hd{padding:10px 8px 4px;font-size:11px;font-weight:600;color:var(--muted);letter-spacing:.02em}
      .mw-group-hd:first-child{padding-top:4px}
      .mw-history .mw-meeting{position:relative;display:block;width:100%;text-align:left;background:transparent;border-color:transparent;padding:8px 10px;border-radius:9px;margin-bottom:2px;overflow:hidden}
      .mw-history .mw-meeting:not(:disabled):hover{background:rgba(255,255,255,.72);border-color:transparent}
      .mw-history .mw-meeting[aria-current=true]{background:#fff;border-color:var(--border);box-shadow:0 1px 3px rgba(15,23,42,.04)}
      .mw-meeting strong{display:block;font-size:13px;font-weight:500;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .mw-meeting[aria-current=true] strong{font-weight:600}
      .mw-meeting-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;font-size:11.5px;color:var(--muted)}
      .mw-status-pill{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:500;color:var(--ink-secondary)}
      .mw-status-pill.is-live{color:var(--crimson)}.mw-status-pill.is-err{color:var(--crimson)}.mw-status-pill.is-proc{color:var(--accent)}
      .mw-status-dot{width:5px;height:5px;border-radius:50%;background:currentColor}
      .mw-row-warn{display:inline-flex;align-items:center;gap:3px;color:var(--amber);font-size:11px;font-weight:500}
      .mw-warn-dot{width:5px;height:5px;border-radius:50%;background:var(--amber)}
      .mw-row-prog{position:absolute;left:10px;right:10px;bottom:2px;height:2px;border-radius:999px;background:var(--border);overflow:hidden}
      .mw-row-prog span{display:block;height:100%;background:var(--accent);border-radius:999px;transition:width .3s ease}
      .mw-row-prog.is-indet span{width:40%;animation:mw-indet 1.4s ease-in-out infinite}
      .mw-history-empty{padding:28px 12px;text-align:center}
      .mw-muted{font-size:12px;color:var(--muted)}
      .mw-stage{min-width:0;min-height:0;flex:1;display:flex;flex-direction:column;background:#fff;position:relative}
      .mw-toast{position:absolute;top:12px;left:50%;transform:translateX(-50%);z-index:40;display:inline-flex;align-items:center;gap:6px;max-width:min(460px,calc(100% - 32px));
        padding:7px 13px;border-radius:999px;font-size:12.5px;font-weight:500;background:#14171f;color:#fff;box-shadow:0 10px 28px rgba(15,23,42,.16);animation:mw-toast-in .18s ease}
      .mw-toast.is-success{background:#fff;color:var(--emerald);border:1px solid var(--emerald-border);box-shadow:0 8px 24px rgba(15,23,42,.08)}
      .mw-toast.is-error{background:var(--crimson-soft);color:var(--crimson);border:1px solid var(--crimson-border);box-shadow:0 8px 24px rgba(225,29,72,.10)}
      .mw-toast-close{width:20px;height:20px;padding:0!important;border:0!important;background:transparent!important;color:inherit!important;opacity:.7;border-radius:50%!important}
      .mw-toast-close:hover{opacity:1}
      @keyframes mw-toast-in{from{opacity:0;transform:translate(-50%,-6px)}to{opacity:1;transform:translate(-50%,0)}}
      @keyframes mw-indet{0%{transform:translateX(-100%)}100%{transform:translateX(260%)}}
      @media(prefers-reduced-motion:reduce){.mw-toast,.mw-row-prog.is-indet span,.mw-progress-track.is-indet div{animation:none}}
      .mw-header{border-bottom:1px solid var(--border);padding:24px 32px 0;flex:none}.mw-header-row{align-items:flex-start;flex-wrap:wrap}
      .mw-tabrow{margin-top:14px;align-items:center}.mw-tabs{display:flex;gap:22px}
      .mw-tabs button{background:transparent;border:0;border-bottom:2px solid transparent;border-radius:0;color:var(--muted);padding:8px 2px 10px;font-size:13.5px;font-weight:500;white-space:nowrap}
      .mw-tabs button:hover:not(:disabled){background:transparent;color:var(--ink-secondary)}
      .mw-tabs button[aria-selected=true]{color:var(--ink);border-bottom-color:var(--accent);font-weight:600}
      .mw-tab-badge{font-size:11px;font-weight:600;padding:0 5px;min-width:17px;height:17px;line-height:17px;border-radius:999px;background:var(--soft);color:var(--ink-secondary)}
      .mw-tabs button[aria-selected=true] .mw-tab-badge{background:var(--accent-soft);color:var(--accent)}
      .mw-split-toggle{border-color:transparent!important;background:transparent!important;color:var(--ink-secondary);padding:5px 9px!important;font-size:12px!important;margin-bottom:4px}
      .mw-split-toggle:hover:not(:disabled){background:var(--soft)!important;color:var(--ink)}
      .mw-split-toggle.is-active{background:var(--accent-soft)!important;color:var(--accent)!important;border-color:var(--accent-border)!important}
      .mw-count-pill{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:rgba(255,255,255,.22);font-size:11px;font-weight:600;font-variant-numeric:tabular-nums}
      .mw-more{position:relative}.mw-pop-right{left:auto!important;right:0}.mw-pop-sep{height:1px;background:var(--border);margin:4px 2px}
      .mw-pop-cancel{color:var(--muted)!important}
      .mw-scroll{overflow:auto;min-height:0;flex:1}.mw-reading{max-width:740px;margin:0 auto;padding:24px 32px 72px}.mw-settings-inner{max-width:760px;margin:0 auto;padding:28px 36px 72px}
      .mw-card{border:1px solid var(--border);border-radius:12px;background:#fff;padding:16px 18px;margin-bottom:12px}
      .mw-empty-hero{max-width:380px;margin:72px auto 0;text-align:center;display:grid;justify-items:center;gap:10px;padding:16px}
      .mw-empty-icon{width:46px;height:46px;border-radius:12px;background:var(--soft);border:1px solid var(--border);display:grid;place-items:center;color:var(--ink-secondary);margin-bottom:2px}
      .mw-empty-hero strong{font-size:16px;font-weight:600}.mw-empty-hero p{margin:0 0 6px;line-height:1.6}
      .mw-state-card{padding:28px 20px;text-align:center;display:grid;justify-items:center;gap:6px;background:var(--rail)}
      .mw-progress-track{width:min(240px,100%);height:3px;border-radius:999px;background:var(--border);overflow:hidden;margin-top:8px}
      .mw-progress-track div{height:100%;background:var(--accent);border-radius:999px;transition:width .3s ease}
      .mw-progress-track.is-indet div{width:40%;animation:mw-indet 1.4s ease-in-out infinite}
      .mw-banner{display:flex;align-items:flex-start;gap:8px;padding:10px 13px;border-radius:10px;font-size:12.5px;margin-bottom:12px;border:1px solid var(--border);line-height:1.5}
      .mw-banner.is-err{background:var(--crimson-soft);border-color:var(--crimson-border);color:var(--crimson)}
      .mw-banner.is-warn{background:var(--amber-soft);border-color:var(--amber-border);color:var(--amber)}
      .mw-error-card{color:var(--crimson);background:var(--crimson-soft);border-color:var(--crimson-border);display:grid;gap:8px}
      .mw-error-card p{margin:0;color:var(--ink-secondary);font-size:13px}.mw-error{color:var(--crimson)}
      .mw-error-inline{display:inline-block;margin-top:6px;font-size:12px;color:var(--crimson)}
      .mw-minutes section{margin:22px 0}.mw-minutes h2{font-size:11.5px;font-weight:600;color:var(--muted);letter-spacing:.04em;margin:0 0 8px}
      .mw-minutes ul{list-style:none;padding:0;margin:0;border:1px solid var(--border);border-radius:12px;background:#fff;overflow:visible}
      .mw-minutes li{position:relative;padding:12px 16px;margin:0;border-bottom:1px solid var(--border);transition:background .15s ease}.mw-minutes li:last-child{border-bottom:0}
      .mw-minutes li.is-approved{background:#f8faff}.mw-minutes li.is-approved::before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:2.5px;border-radius:0 2px 2px 0;background:var(--accent)}
      .mw-minutes .mw-sec-summary ul{border:0;border-radius:0;background:transparent}
      .mw-minutes .mw-sec-summary li{border:0;padding:4px 0 4px 16px;line-height:1.7;color:var(--ink)}
      .mw-minutes .mw-sec-summary li::before{content:"";position:absolute;left:3px;top:14px;width:4.5px;height:4.5px;border-radius:50%;background:var(--border-strong)}
      .mw-minutes .mw-sec-questions ul{background:var(--rail)}
      .mw-sec-empty{margin:0;padding:10px 2px;font-size:12.5px}
      .mw-item-context{margin-top:4px;line-height:1.55}
      .mw-review-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:0 0 12px;border-bottom:1px solid var(--border);font-size:12px;color:var(--ink-secondary)}
      .mw-review-stat{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.mw-review-count{font-weight:600;color:var(--ink)}
      .mw-review-toggle{padding:3px 8px!important;font-size:11.5px!important}
      .mw-item-meta{display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap}
      .mw-stamp-end{margin-inline-start:auto}
      .mw-review-label{display:flex;align-items:flex-start;gap:10px;width:100%;cursor:pointer;line-height:1.55}
      .mw-review-label input[type=checkbox]{appearance:none;-webkit-appearance:none;flex:none;width:16px;height:16px;margin-top:3px;border-radius:5px;border:1.5px solid var(--border-strong);background:#fff;cursor:pointer;transition:background .15s ease,border-color .15s ease;position:relative}
      .mw-review-label input[type=checkbox]:hover:not(:disabled){border-color:var(--accent)}
      .mw-review-label input[type=checkbox]:checked{background:var(--accent);border-color:var(--accent);background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23fff' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.5 8.5 6.5 11.5 12.5 4.8'/%3E%3C/svg%3E");background-size:12px;background-position:center;background-repeat:no-repeat}
      .mw-consent{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ink);cursor:pointer}.mw-consent input{flex:none}
      .mw-root .mw-stamp{background:var(--soft);color:var(--ink-secondary);border:1px solid var(--border);font-size:11px;padding:2px 6px;border-radius:6px;font-weight:500}
      .mw-root .mw-stamp:hover:not(:disabled){background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent)}
      .mw-notes{padding:0;overflow:hidden;display:flex;flex-direction:column}.mw-notes p{padding:16px 14px;margin:0}
      .mw-notes ul{padding:4px 0!important;max-height:56vh}
      .mw-notes li{display:flex;align-items:flex-start;gap:10px;padding:10px 14px;border-bottom:1px solid #f1f4f9}
      .mw-notes li:last-child{border-bottom:0}.mw-note-text{min-width:0;flex:1;white-space:pre-wrap;word-break:break-word;cursor:text;line-height:1.6}
      .mw-notes-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;border-bottom:1px solid var(--border);background:var(--rail);transition:background .15s ease}
      .mw-notes-bar.is-dirty{background:var(--accent-soft)}.mw-notes-bar.is-dirty .mw-muted{color:#3b58ee}
      .mw-note-inline{flex:1;min-width:0;display:flex;gap:6px;align-items:flex-start}.mw-note-inline textarea{width:100%;border:1px solid var(--accent);border-radius:6px;padding:4px 7px;resize:none;outline:none}
      .mw-note-ts-input{width:70px;flex:none;border:1px solid var(--border);border-radius:6px;padding:4px 6px;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:11px;outline:none}
      .mw-note-ts-input:focus{border-color:var(--accent)}
      .mw-note-del{border:0!important;background:transparent!important;color:var(--muted)!important;padding:3px!important;opacity:0;transition:opacity .15s ease,color .15s ease}
      .mw-notes li:hover .mw-note-del,.mw-notes li:focus-within .mw-note-del,.mw-note-del:focus-visible{opacity:1}
      .mw-note-del:hover{color:var(--crimson)!important}
      .mw-note-form{padding:10px 14px;border-top:1px solid var(--border);background:var(--rail)}
      .mw-note-input-row{display:flex;align-items:flex-end;gap:7px;background:#fff;border:1px solid var(--border);border-radius:10px;padding:6px 7px 6px 10px}
      .mw-note-input-row:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px rgba(77,107,254,.08)}
      .mw-note-input-row textarea{flex:1;border:0;outline:none;resize:none;background:transparent;min-height:22px;max-height:84px;padding:2px 0}
      .mw-note-input-row textarea:focus{box-shadow:none}
      .mw-note-send{width:26px;height:26px;padding:0!important;border-radius:7px!important;display:inline-flex;align-items:center;justify-content:center;flex:none}
      .mw-settings-nav{width:232px;padding:16px 12px;gap:6px}.mw-settings-nav h2{margin:8px 8px 4px;font-size:12px;color:var(--muted);font-weight:600}
      .mw-back-btn{width:fit-content;padding:5px 8px!important;font-size:12.5px!important}
      .mw-settings-tab{width:100%!important;justify-content:flex-start!important;text-align:left;background:transparent;border-color:transparent!important;padding:8px 10px!important;font-size:13px!important;color:var(--ink-secondary)}
      .mw-settings-tab[aria-current=page]{background:var(--hover)!important;border-color:transparent!important;color:var(--ink);font-weight:600}
      .mw-dirty-dot{width:6px;height:6px;border-radius:50%;background:#fde047;margin-left:2px}
      .mw-split{width:clamp(260px,34%,396px);min-height:0;flex:none;display:flex;flex-direction:column;background:var(--rail);border-left:1px solid var(--border)}
      .mw-split-head{padding:12px 14px;background:#fff;border-bottom:1px solid var(--border);font-size:13.5px}.mw-split-body{padding:0 14px 20px}
      .mw-playback-sticky{position:sticky;top:0;z-index:4;padding:12px 0 10px;background:rgba(255,255,255,.94);backdrop-filter:blur(10px);display:grid;gap:8px;border-bottom:1px solid #f1f4f9;margin-bottom:6px}
      .mw-split .mw-playback-sticky{background:rgba(250,251,253,.95)}
      .mw-player{background:#fff;border:1px solid var(--border);border-radius:11px;padding:10px 12px}
      .mw-no-audio{margin:0;padding:4px 2px}
      .mw-track-switch{display:inline-flex;gap:2px;background:var(--soft);padding:2px;border-radius:7px}
      .mw-track-switch button{border:0!important;background:transparent;padding:2px 8px!important;font-size:11.5px!important;border-radius:5px!important;color:var(--muted)}
      .mw-track-switch button[aria-pressed=true]{background:#fff!important;color:var(--ink)!important;box-shadow:0 1px 2px rgba(15,23,42,.06)}
      .mw-audio-hidden{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden}
      .mw-audio-row{display:flex;align-items:center;gap:10px;width:100%;margin-top:8px}
      .mw-play-circle{width:30px;height:30px;border-radius:50%!important;padding:0!important;display:inline-flex;align-items:center;justify-content:center;
        background:#fff!important;color:var(--ink)!important;border-color:var(--border-strong)!important;flex:none}
      .mw-play-circle:hover:not(:disabled){border-color:var(--accent)!important;color:var(--accent)!important}
      .mw-scrub-bar{flex:1;height:18px;display:flex;align-items:center;cursor:pointer;position:relative}
      .mw-scrub-track{position:relative;width:100%;height:4px;border-radius:999px;background:var(--border)}
      .mw-scrub-fill{height:100%;background:var(--accent);border-radius:999px}
      .mw-scrub-thumb{position:absolute;top:50%;width:10px;height:10px;border-radius:50%;background:var(--accent);border:2px solid #fff;box-shadow:0 1px 4px rgba(15,23,42,.22);transform:translate(-50%,-50%) scale(0);transition:transform .15s ease}
      .mw-scrub-bar:hover .mw-scrub-thumb,.mw-scrub-bar:focus-visible .mw-scrub-thumb{transform:translate(-50%,-50%) scale(1)}
      .mw-speaker-link{border:0!important;background:transparent!important;padding:0!important;font-family:inherit;font-size:12.5px;font-weight:600;color:var(--ink)}
      .mw-speaker-link:hover:not(:disabled){color:var(--accent)}
      .mw-header-meta-wrap{position:relative;min-width:0;flex:1}.mw-meta-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}
      .mw-tpl-btn{background:var(--soft)!important;border:1px solid var(--border)!important;border-radius:6px!important;padding:1px 7px!important;height:22px;color:var(--ink-secondary)!important;font-size:11.5px!important;gap:3px!important}
      .mw-tpl-btn:hover:not(:disabled){background:var(--accent-soft)!important;border-color:var(--accent-border)!important;color:var(--accent)!important}
      .mw-inline-wrap{position:relative;display:inline-flex;align-items:center}
      .mw-chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 12px}
      .mw-chip{display:inline-flex;align-items:center;gap:4px;height:24px;font-size:11.5px;font-weight:500;padding:0 8px;border-radius:6px;border:1px solid var(--border);background:var(--soft);color:var(--ink-secondary)}
      .mw-chip.warn{color:var(--amber);border-color:var(--amber-border);background:var(--amber-soft)}
      .mw-chip-del{border:0!important;background:transparent!important;padding:1px!important;color:var(--muted)!important}.mw-chip-del:hover{color:var(--crimson)!important}
      .mw-device-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
      .mw-device-head h2{margin:0}
      .mw-root .mw-test-btn{height:28px;padding:0 11px 0 9px;border-radius:999px;font-size:12px;color:var(--ink-secondary);background:var(--soft);border-color:transparent}
      .mw-root .mw-test-btn:hover:not(:disabled){color:var(--accent);background:var(--accent-soft)}
      .mw-device-card p{margin:6px 0 12px}
      .mw-device-source{display:flex;gap:12px;flex-wrap:wrap}.mw-device-source label{flex:1;min-width:min(240px,100%)}
      .mw-device-card select{width:100%;min-width:0}
      .mw-test-result{display:grid;gap:4px;margin-top:14px;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--rail)}
      .mw-test-result.ok{background:var(--emerald-soft);border-color:var(--emerald-border);color:var(--emerald)}
      .mw-test-result.err{background:var(--crimson-soft);border-color:var(--crimson-border);color:var(--crimson)}
      .mw-test-line{display:flex;align-items:center;gap:8px;min-width:0;font-weight:500}
      .mw-test-dot{flex:none;width:8px;height:8px;border-radius:50%;background:currentColor}
      .mw-test-result.is-loading .mw-test-dot{animation:mw-pulse 1s ease-in-out infinite}
      @keyframes mw-pulse{50%{opacity:.3}}
      .mw-test-result .mw-test-dot{box-shadow:0 0 0 3px color-mix(in srgb,currentColor 18%,transparent)}
      .mw-test-meter{display:inline-flex;align-items:center;gap:8px;margin-inline-start:auto;color:var(--ink-secondary);font-weight:400}
      .mw-test-result.err .mw-muted,.mw-test-result.ok .mw-muted{color:inherit;opacity:.75}
      .mw-test-note{font-size:12px;font-weight:400;opacity:.9}
      .mw-model{display:grid;gap:10px;margin-top:12px}
      .mw-model-state{display:inline-flex;align-items:center;gap:8px;width:fit-content;margin:0;padding:6px 11px;border-radius:999px;font-size:12.5px;font-weight:500}
      .mw-model-state.is-ok{color:var(--emerald);background:var(--emerald-soft);border:1px solid var(--emerald-border)}
      .mw-model-progress{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
      .mw-model-progress .mw-progress-track{flex:1;min-width:120px;max-width:260px;margin-top:0}
      .mw-more-settings{font-size:12.5px}
      .mw-more-settings summary{width:fit-content;color:var(--muted);cursor:pointer;user-select:none}
      .mw-more-settings summary:hover{color:var(--ink)}
      .mw-more-body{display:grid;gap:10px;margin-top:10px;padding:12px 14px;border-radius:10px;background:var(--rail);border:1px solid var(--border)}
      .mw-root .mw-more-body label{display:grid;gap:4px;font-size:12px;color:var(--ink-secondary)}
      .mw-root .mw-more-body input{flex:1;min-width:0}
.mw-val-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;padding:8px 11px;border-radius:8px;font-size:12px;border:1px solid var(--border)}
      .mw-val-bar.ok{background:var(--emerald-soft);border-color:var(--emerald-border);color:var(--emerald)}
      .mw-val-bar.err{background:var(--crimson-soft);border-color:var(--crimson-border);color:var(--crimson)}
      .mw-pop-menu{position:absolute;left:0;top:100%;z-index:20;margin-top:4px;min-width:200px;max-width:calc(100vw - 32px);padding:5px;background:#fff;
        border:1px solid var(--border);border-radius:10px;box-shadow:0 12px 30px rgba(15,23,42,.11),0 2px 6px rgba(15,23,42,.04);display:grid;gap:2px}
      .mw-pop-inline{min-width:240px;max-width:calc(100vw - 32px)}
      .mw-split-backdrop{display:none}
      .mw-pop-title{font-size:11px;font-weight:600;color:var(--muted);padding:4px 8px 3px}
      .mw-pop-menu button{width:100%;justify-content:flex-start;text-align:left;border-color:transparent!important;padding:6px 8px;border-radius:7px;font-size:12.5px}
      .mw-pop-input{display:flex;gap:4px;margin-top:4px;padding:2px 2px 0}.mw-pop-input input{flex:1;min-width:0;border:1px solid var(--border);border-radius:6px;padding:4px 7px;font-size:12px}
      .mw-pop-input button{width:auto!important;flex:none}
      .mw-richtext-preview{max-height:60vh;overflow:auto;padding:14px 16px;border:1px solid var(--border);border-radius:10px;background:#fff}
      .mw-modal-mask{position:fixed;inset:0;z-index:90;background:rgba(15,23,42,.24);backdrop-filter:blur(3px);display:grid;place-items:center;padding:16px}
      .mw-modal-box{width:min(460px,100%);background:#fff;border:1px solid var(--border);border-radius:14px;padding:20px 22px;box-shadow:0 18px 44px rgba(15,23,42,.16);display:grid;gap:12px}
      .mw-modal-wide{width:min(640px,100%)}
      .mw-modal-box label{display:grid;gap:4px;font-size:12px;color:var(--ink-secondary)}
      .mw-modal-box input{border:1px solid var(--border);border-radius:8px;padding:6px 10px}
      .mw-modal-actions{display:flex;justify-content:flex-end;gap:8px}
      .mw-text{white-space:pre-wrap;font:12.5px/1.65 "JetBrains Mono",ui-monospace,monospace}
      .mw-transcript{display:grid;gap:0}
      .mw-tx-line{display:grid;grid-template-columns:56px minmax(0,1fr);align-items:baseline;gap:8px;padding:9px 10px;border-bottom:1px solid #f1f4f9;border-radius:8px;transition:background .15s ease;font-size:13.5px;line-height:1.65}
      .mw-tx-line:hover{background:var(--rail)}
      .mw-tx-line:last-child{border-bottom:0}
      .mw-tx-ts{display:flex;align-items:center}
      .mw-tx-body{min-width:0;white-space:pre-wrap;word-break:break-word;color:var(--ink)}
      .mw-transcript .mw-highlight{background:var(--accent-soft);box-shadow:inset 2.5px 0 0 var(--accent)}
      .mw-settings-nav strong{display:block;border-radius:8px;background:#fff;border:1px solid var(--border);padding:8px}
      .mw-settings .mw-header-row{padding-bottom:14px;border-bottom:1px solid var(--border)}.mw-settings p{margin:3px 0 10px}
      .mw-settings-cards{padding-top:16px}.mw-settings-cards select{display:block;max-width:100%;min-width:min(220px,100%);margin:4px 0 10px}
      .mw-settings .mw-consent{padding:4px 0}.mw-asr{margin-top:8px}
      .mw-field-hint{display:block;margin:-4px 0 6px;font-size:11.5px}
      .mw-secret-row{display:flex;align-items:center;gap:6px}.mw-secret-row input{flex:1;min-width:0}
      .mw-people-add{display:grid;grid-template-columns:1fr 1.35fr auto;gap:8px;align-items:center}
      .mw-tpl-card{gap:16px}.mw-tpl-head{display:flex;align-items:center;gap:8px;margin-bottom:3px}
      .mw-ext-asr{display:grid;gap:9px;margin-top:10px}.mw-ext-asr label{display:grid;gap:4px;font-size:12px;color:var(--ink-secondary)}
      @container meeting-main (max-width:960px){.mw-rail{width:224px}.mw-header,.mw-reading,.mw-settings-inner{padding-left:16px;padding-right:16px}}
      @container meeting-main (max-width:790px){.mw-split{position:absolute;z-index:3;top:0;right:0;bottom:0;width:min(365px,100%);box-shadow:0 8px 32px rgba(15,23,42,.14)}
        .mw-split-backdrop{display:block;position:absolute;inset:0;z-index:2;background:rgba(15,23,42,.18)}}
      @container meeting-main (max-width:540px){.mw-shell{flex-direction:column}.mw-rail{width:100%;max-height:45%;border-right:0;border-bottom:1px solid var(--border)}
        .mw-settings-nav{max-height:none;flex-direction:row;flex-wrap:wrap;align-items:center;padding:8px 12px;gap:5px}
        .mw-settings-nav h2{display:none}.mw-settings-tab{width:auto!important;padding:6px 9px!important}
        .mw-people-add{grid-template-columns:1fr}.mw-detail-wrap{height:auto;overflow:hidden}.mw-header{padding-top:12px}.mw-rail-head{padding:8px 12px;gap:6px}}
    `;

    const inject = ['slots', 'connection', 'layout', 'sessions', 'uiWorkspace', 'conversation', 'workspaces'];
    return { apply, inject };
  },
});
