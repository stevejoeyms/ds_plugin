# Proposal: Meeting Workspace UI/UX Alignment & v3 Contract Compliance

## Why
The `wip/windows-mvp` snapshot (`b467bb8`) delivered the DSH plugin skeleton (`plugins/meeting-workspace/`), but has three critical gaps against the authoritative Figma prototype (`docs/dsh-windows-flow.html`) and v3 OpenSpec baseline (`REQ-MS-02`, `REQ-MS-04`, `R-FACT-05`):
1. **Cross-page floating ball blocker (G1)**: `RecordingOverlay` uses `position: absolute` without `z-index`, relies on single-instance `life` closure cleanup that can abort polling/actions on host remount, and blocks start/stop with native `window.confirm`.
2. **UI/UX divergence**: Missing the 3-state floating controller (`micro-orb` / `orb-capsule` / app-wide draggable+resizable `note-pad`), live `.vol-meter`, inline edit/delete + `根据最新手记更新纪要` in `会中手记`, async completion bubble (`查看纪要`), and minimalist styling without bloated review/blockquote cards.
3. **Contract drift in `workflow.js`**: Outputs `user_notes[].timestamp` instead of required `ts`, omits `evidence_source: "user_note"` (`"会前"` / `"会后"` / `MM:SS`) and `R-FACT-05` handnote fusion.

## Scope & Windows Isolation
- **In scope**: `plugins/meeting-workspace/` (`client.js`, `workflow.js`, `service.js`), mock/controlled recorder adapter for non-Windows UI regression, Node & Python tests.
- **On hold (Windows-only)**: `native/WindowsRecorder.cs`, `scripts/windows-audio-*`, physical WASAPI dual-track testing, and Electron Desktop Windows installer remain untouched behind `deps.recorder`.
