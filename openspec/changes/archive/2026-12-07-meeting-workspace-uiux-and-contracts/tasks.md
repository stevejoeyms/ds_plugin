# Tasks

- [x] Author OpenSpec change artifacts (`proposal.md`, `design.md`, `specs/meeting-skills/spec.md`, `tasks.md`).
- [x] Run Left-Shift Spec Audit and refine OpenSpec artifacts (`openspec validate --all --strict` passing).
- [x] Align `plugins/meeting-workspace/workflow.js` & `service.js` with `meeting-artifact.schema.json` (`user_notes[].ts`, `evidence_source="user_note"`, `R-FACT-05`, `user_speaker_map`, `template_*`).
- [x] Fix `RecordingOverlay` cross-page lifecycle/positioning (`position: fixed`, safe `mount()` ownership, in-app confirm modal) and align `client.js` UI/UX with `docs/dsh-windows-flow.html` (3-state floating control, app-wide `note-pad`, `.vol-meter`, inline/delete notes + sync to minutes, async completion bubble, minimalist `Minutes` & 4-tab `Settings`).
- [x] Update `scripts/ui-workspace-live-record.mjs` for the in-app confirm modal and add controlled non-Windows recorder & cross-page UI/contract regression tests under `tests/`.
- [x] Run Blind Read-Only Code Review and full Gate (`openspec validate --all --strict`, Node tests, Python `run_gate.py`).
- [x] Archive OpenSpec change and commit.
