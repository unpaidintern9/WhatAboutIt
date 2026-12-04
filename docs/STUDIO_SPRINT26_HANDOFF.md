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
| 94 | Physical source mapping and layout guard | No invented speaker maps; wide mapping and synchronized dual-feed stacking held |
| 95 | Compact verified-plan flow in existing Review and full assistant | Bounded local command parser and explicit operation arrays, not autonomous LLM editing |
| 96 | One grouped reversible draft change through existing queue | Current app compare and saved readback; Undo is session-only |
| 97 | Source checks and exact saved draft receipt | Creative/media quality remains review required |
| 98 | Production advice, earlier discussion, direction controls, relationships and preference outcome | Existing backend owns standing preference approval; no automatic memory change |
| 99 | Camera/caption evidence, live 90/120s bound and lazy job checkpoint pages | Source/output times distinct; last page not a quality certificate |
| 100 | Regression fixtures and release qualification | Full Windows CI, live authenticated and real-footage acceptance required |

No changes to recording controls, codecs, recording service, original files, recording-store, timeline-store, timeline engine, collaboration, export-store, package/lockfiles or save format. Review loading only caches the inventory already returned by the existing loader. Existing save queue is used without a replacement writer; confirmSaved performs a read-only exact edit-state readback. Local auth uses existing session and verifies current project. Original files never uploaded by verified local flow. Imported/source aliases, cloud-only proxies and unconfirmed clocks are held. Existing offline quick-edit path remains independent.

Important: native approval and source checks, renderer compare and save readback are separate; this is not a cross-process atomic compare-and-swap for concurrent external writers. Multi-window or external write acceptance remains required. No durable undo history is introduced. No local LLM or unrestricted filesystem/shell access. No source-clock equivalence or synchronized multi-feed stack certification; no new camera tracking or render engine. No production mutation, spend, backend deployment or app release in this branch. Backend full-episode normalization, independent real-dialogue accuracy, reaction classification, advanced correction, listening and lip sync remain unaccepted. Release only after normal CI and explicit approval.
