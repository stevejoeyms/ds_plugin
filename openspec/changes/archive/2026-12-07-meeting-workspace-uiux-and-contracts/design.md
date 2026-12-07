# Design: UI/UX Minimalism, Cross-Page Floating Control & v3 Contracts

## 1. Architecture & Windows Isolation
`service.js` isolates native capture via `createMeetingService(ctx, root, life, { recorder, recover })`. We keep `recorder.js`, `native/WindowsRecorder.cs`, and `scripts/windows-audio-*` untouched (on hold for Windows), and add a test-only controlled recorder double under `tests/` for non-Windows UI & G1 cross-page regression.

## 2. Floating Overlay & Cross-Page Resilience (`client.js`)
- **Fixed App-Wide Layer**: Mount `aside.mw-float` with `position: fixed; right: 20px; bottom: 20px; z-index: 80` so `Plugins` or chat containers cannot clip or obscure controls. Preserve `[data-meeting-recording-overlay]`, `button[aria-expanded]`, `结束录音`, `暂停录音`, `继续录音`, `打开会议`, `记手记`.
- **Mount Ownership**: Guard `createRecordingStore.mount()` cleanup with `if (life === owner)` and avoid resetting in-flight `busy` on remount so late unmounts or route switches never clobber polling or active mutations.
- **3-State Minimalist UI** (aligned with `docs/dsh-windows-flow.html`):
  1. `micro-orb`: compact status ball + mini timer + `.teams-ping` / `#orb-bubble` (`查看纪要`) when `createRecordingStore` observes a tracked `queued`/`transcribing`/`summarizing` job transition to `ready`.
  2. `orb-capsule`: expanded bar with live `.vol-meter` (animated when `recording`, frozen when `paused`), `记手记`, `暂停/继续录音`, `结束录音`, `打开会议`.
  3. `note-pad`: app-wide draggable & resizable scratchpad inside `RecordingOverlay` owning `note` RPC calls for `live.id`, so clicking `记手记` opens it in-place without forcing navigation.
- **In-App Confirm Modal**: Replace blocking `window.confirm` with `.mw-modal-mask` (`role="dialog"`) for start/stop confirmation, and update `scripts/ui-workspace-live-record.mjs` to interact with the modal.

## 3. Minimalist Workspace, Handnotes & Settings (`client.js`)
- **会中手记 (`Notes`)**: Inline click-to-edit `<textarea>`, delete (`×`), and `根据最新手记更新纪要` (`retry` sync).
- **会议纪要 (`Minutes`)**: Remove bloated `.mw-review` box and `blockquote` walls in favor of clean typography + compact `[MM:SS]`/`[会后]` evidence pills (`title="查看证据"`), while preserving `ui-workspace-e2e.mjs` DOM contracts (`已审核 X / Y`, `已保存审核结果。`, `.mw-minutes > section > h2`, `ul > li > label > input[aria-label^="审核："]`).
- **Settings**: 4-tab minimalist navigation (`转写与模型` default active, `术语与人名`, `纪要模板`, `Teams 提醒`), preserving `准备本机转写模型`, `[name="allowTranscriptUpload"]`, `[name="summaryModel"]`, `保存设置`, `返回会议助手`.

## 4. v3 Contract & `R-FACT-05` Alignment (`workflow.js`, `service.js`)
- Emit `artifact.user_notes` with required `ts` (instead of `timestamp`) and optional `line_id`.
- Pass isolated `notes` into `buildWorkflow` prompt. In `evidenceFor`: when `evidence_source === 'user_note'`, require non-empty `notes`, validate `evidence_timestamp` against `"会前" | "会后" | MM:SS`, validate `evidence_quote` against `notes[*].text`, and reject uncertain/question notes (`?`/`？`/`是否`/`待确认`/`建议`) in `decisions`.
- Allow `groundedOwner` to match owners explicitly assigned in `notes[*].text` when `evidence_source === 'user_note'`. Pass through optional `user_speaker_map` and `template_*` metadata.
