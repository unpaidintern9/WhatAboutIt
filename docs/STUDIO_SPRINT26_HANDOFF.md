# Studio Sprint 26 — shared editing integration (tasks 81–100)
Baseline: merged Studio v0.2.99, main 66bde54d345ae14eaab7ed1b249967fe28afa964. Package: whataboutit-web-studio-sprint26-CUMULATIVE.zip, 58/58 listed checksums verified; source f793877606f1dfad1799ce1ab6e16bbde70c77a3. The three inspected Studio blobs match the baseline. The canonical package is the authority for the wire types and validation constraints. This implementation uses a typed, conservative local subset and fixed normalized profile metadata; it does not replace the canonical cloud renderer or claim every canonical profile can execute locally.

| Task | Source delivery | Acceptance boundary |
|---|---|---|
| 81 | Cumulative package and source baseline | Integrity verified |
| 82 | Authenticated editing descriptor and capability checks | Signed-in runtime smoke pending |
| 83 | Shared typed draft/plan/receipt and local normalized profile | Strict subset, no cloud profile migration |
| 84 | 90 kHz to integer ms, explicit quantization receipt | Reject collapse, overlap, out-of-bounds |
| 85 | Numeric revision and canonical edit-state identity | Saved/current state comparison |
| 86 | Main-owned Review inventory and read-only episode path check | Native local originals only |
| 87 | Full SHA-256 source recheck before approval | Native fixture tests; installed acceptance pending |
| 88 | Exact normalized plan hash and native confirmation | Session/project bound, no cloud authority |
| 89 | Arbitrary explicit source-time keep/cut | Existing timeline primitive; keep asserts retained interval |
| 90 | Complete camera intervals, prior decision restoration | Zero-offset exact cut transitions only; unresolved fallback held |
| 91 | Explicit local caption text/intervals | Repeated spoken words preserved; no inferred ASR correction |
| 92 | Microphone gain via existing volume units | Whole-track 0.5–2, conflicting automation held |
| 93 | Brightness conversion via existing export eq=brightness/100 | Whole-track −0.10..0.10; exact .01 steps |
| 94 | Dedicated local portrait reel renderer with explicit dual-camera/mic mapping, recorded wide angle and automatic activity-based direction | Existing full-episode timeline continues to hold stacked edits; actual podcast footage acceptance remains separate |
| 95 | Compact verified-plan flow in existing Review and full assistant | Bounded local command parser and explicit operation arrays, not autonomous LLM editing |
| 96 | One grouped reversible draft change through existing queue | Current app compare and saved readback; Undo is session-only |
| 97 | Source checks and exact saved draft receipt | Creative/media quality remains review required |
| 98 | Production advice, earlier discussion, direction controls, relationships and preference outcome | Existing backend owns standing preference approval; no automatic memory change |
| 99 | Camera/caption evidence, live 90/120s bound and lazy job checkpoint pages | Source/output times distinct; last page not a quality certificate |
| 100 | Regression fixtures and release qualification | Full Windows CI, live authenticated and real-footage acceptance required |

No changes to recording controls, codecs, recording service, original files, recording-store, timeline-store, timeline engine, collaboration, export-store, package/lockfiles or save format. Review loading only caches the inventory already returned by the existing loader. Existing save queue is used without a replacement writer; confirmSaved performs a read-only exact edit-state readback. Local auth uses existing session and verifies current project. Original files never uploaded by verified local flow. Imported/source aliases, cloud-only proxies and unconfirmed clocks are held. Existing offline quick-edit path remains independent.

Important: native approval and source checks, renderer compare and save readback are separate; this is not a cross-process atomic compare-and-swap for concurrent external writers. Multi-window or external write acceptance remains required. No durable undo history is introduced. No local LLM or unrestricted filesystem/shell access. The new dedicated reel renderer supports synchronized independent feeds using reviewed source-clock offsets and a continuous two-mic mix; it does not certify real-dialogue lip sync or automatic face tracking. No modifications to the existing full-episode render engine. No production mutation, spend, backend deployment or app release in this branch. Backend full-episode normalization, independent real-dialogue accuracy, reaction classification, advanced correction, listening and lip sync remain unaccepted. Release only after normal CI and explicit approval.

## Task 94 reel continuation
Local Review AI → Local edit → AI reels. Select a source range (2–120 seconds in 100 ms increments), two distinct camera/mic pairs, optional actual wide camera, explicit sync confirmation and saved captions. Automatic layout is a conservative acoustic-energy heuristic (sustained activity, minimum holds, capped switch rate), not a speaker diarization or reaction classifier; manual stacked/focus/wide modes remain available. Uses the existing bundled FFmpeg with independent top/bottom source crops, 1080×1920/30 fps H.264/AAC, continuous two-microphone mix with conservative high/low-pass and limiter, ASS captions in ivory/pink/dark palette, and existing playback URLs. Source hashes and saved draft are rechecked before and after rendering. The output is a distinct Exports/AI Reel UUID/reel.mp4 and receipt; original files, capture and existing save/export engine stay untouched. Capture aborts reel work; cancellation and errors withhold the result. The technical receipt checks frame count, dimensions, codecs, duration, decoding and output hash. Synthetic media verifies independent-feed pixel colors and continuous decoded audio; actual podcast footage and creative owner acceptance remain required. No automatic face tracking, advanced denoising, inferred reactions, upload, or full-episode stacking claim.

### Windows reel regression follow-up
Run 47363800319: lint and typecheck passed; 604/605 tests passed, including the native source-path tests and five reel-plan tests. The Windows FFmpeg fixture failed the final wide-camera green-channel assertion, although both independent stacked halves passed. Do not label that run as a pass. This correction makes camera fan-out and frame-index trimming explicit, normalizes output to 30 fps, and verifies exact sequentially decoded frame indices (including boundaries) against strict RGB assertions and an independently decoded wide-source sample. Local FFmpeg 7.1 synthetic proof is not a substitute for bundled Windows FFmpeg verification. The existing full-episode export and recording paths are untouched.
