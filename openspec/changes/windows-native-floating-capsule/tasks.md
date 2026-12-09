# Tasks

## 1. Windows native control surface

- [x] 1.1 [Native/UI, SC-MS-11-B, Layer 1/3] Implement WPF three-state helper, bundled SVG paths, DPI/position restore and cached Framework compilation; prove clean compiler exit and collect DPI bounds and same-state screenshots under `mvp-evidence/`.
- [ ] 1.2 [Native/UI, SC-MS-11-B, Layer 1/3] Implement nonactivating control and deliberate IME focus, confirmation/draft handling; verify foreground HWND, IME composition, ACK/failure and no stop on cancel under `mvp-evidence/`.
- [x] 1.3 [Host/protocol, SC-MS-11-C, Layer 1/3] Add bounded UTF-8 protocol, event/telemetry snapshots, active-meeting scoped idempotency and parent/EOF cleanup; verify split/overlimit/replay/restart in `meeting-floating-overlay.test.mjs` and retain sanitized lifecycle evidence under `mvp-evidence/`.
- [ ] 1.4 [Client/host, SC-MS-11/11-B, Layer 1/3] Wire PiP-first native fallback, ready handshake, return and correct host foreground/navigation; prove isolated installed-host fallback, crash recovery and exact meeting selection with a second window present, under `mvp-evidence/`.

## 2. Windows local ASR

- [x] 2.1 [Trust/package, SC-MS-14-A, Layer 1/2] Pin known release hashes from reviewed provenance, enforce architecture and byte/extraction limits, use absolute System32 tar; verify rejection of tampered assets and record provenance and runtime asset SHA-256 under `mvp-evidence/`.
- [x] 2.2 [Lifecycle/parser, SC-MS-14-A/14-B, Layer 1/2] Preserve old ready assets and visible failed download status, serialize cancel/retry, distinguish execution/storage errors, normalize quoted paths and quiet JSON; verify local ASR boundary tests and real downloads/import in isolated data dir.
- [x] 2.3 [Checkpoint/storage, SC-MS-14-B, Layer 1/2] Pin immutable version per job, retain referenced assets and recover after restart; demonstrate A鈫払 publication, recovery on A and new job on B, no fallback on missing A or legacy lock, record digest per run under `mvp-evidence/`.

## 3. Integration and evidence

- [ ] 3.1 [Gate, SC-MS-11/14, Layer 1] Run Node/Python unit suites, bundle stage and manifest checks, WPF compilation, strict OpenSpec validation, and capture `.gate/windows-e2e/report.json` and tree digest in `verification.md`.
- [ ] 3.2 [Golden, SC-MS-14-A/14-B, Layer 2] Run isolated public fetch and real 35-second mixed-language offline WAV plus 10-minute slicing sample, Chinese path/Defender timing, bad source and host-priority cases; retain exit codes and redacted results under `mvp-evidence/`.
- [ ] 3.3 [Real host, SC-MS-11/11-B/11-C, Layer 3] Run CAP-P3/N3/C2/C3/U1/U2 against official installed host, including Teams/PPT focus, IME, mixed DPI and unplug. Distinguish unavailable hardware/consent from pass; record sanitized evidence under `mvp-evidence/`.
- [ ] 3.4 [Live workflow, SC-MS-11/14, Layer 4] With explicit consent and isolated profile, verify Teams/dual-track/plug change, offline ASR, and separately authorized text summary/review/handoff; record `verification.md` and complete independent blind reviews.

## Workflow follow-up

- Archive only after prerequisites, archive-check and actual E2E evidence pass. Revalidate strict and check requirement ID uniqueness after sync/archive.
