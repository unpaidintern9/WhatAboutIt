# Studio modernization Sprint 02 — source delivery / partial acceptance

Branch: feature/studio-ai-modernization. Sprint 01 baseline: 510974d467e6fa8ba90762bb35eddc646bfcd0cc. Main baseline: c9423e744ca668e86e631d00f7afd38eaa160a05. No main merge, release, dependency or lockfile changes; no live inference, actual media processing, or cloud mutation invoked by this development session.

## Scope and verification
- Reused source-inspected web gateway endpoints (authentication, capabilities, operating policy, studio catalog/manifest/analysis/highlights, conversations, memories, exact plan approval, execution and child job controls, artifact results and playback tickets). Backend remains responsible for permission, budget and media admission. No new model infrastructure.
- Added scoped and revision-checked episode evidence, coverage unions, highlight cards, exact approval and idempotency boundaries, reel progress/cancel/retry, prior result lookup, readback-gated browser playback, optional account-scoped local conversation references (IDs only), local caption search/cuts via the existing timeline operations and save queue, optional production prompt presets. Original media and source folders unchanged. Cross-source cloud-to-local timeline mapping is not implemented.
- Exact component blob 2216e2a180050faa427f20d57138694044483628 and stylesheet blob ea6e5da9b36167d30e9ffa61998ebe64562341bf were reproduced in a local isolated browser fixture. TypeScript transpilation succeeded, Chromium rendered the component with zero page errors and both episode-intelligence and plan controls present. Sample data and reconstructed navigation shell, not a full Electron screenshot or runtime acceptance. Screenshot supplied in chat.
- GitHub DNS was unavailable in the local container; full app checkout, dependency installation, existing regression suite, Electron build, hardware capture, installed visual acceptance and live gateway tests remain pending. New Vitest test sources are committed but not claimed executed. No CI or release started.
- All original eight navigation labels remain in order; AI Assistant is the only new label. Existing recording, storage, collaboration transport, export and timeline engine source files are unchanged; the new local caption edit calls the existing save queue and undoable timeline functions.
- Decisions: existing backend per-plan cap (at most $0.25, narrowed by verified policy) retained; no automatic paid processing or automatic retry; cloud preview opens the existing signed gateway playback in the browser rather than broadening Electron renderer CSP; no new media-download/write-back path; brand intro/outro not hardcoded. Optional saved references are separate from recording storage and device-scoped; account-wide history discovery not supplied by the inspected gateway.

## Tasks 21–40 acceptance status
| # | Status | Remaining |
|---|---|---|
| 21 | Blocked | Full local regression, lint/build, Electron runtime |
| 22 | Partial | Actual committed production component preview; installed full-screen/installer verification |
| 23 | Partial | Gateway wired; live credentials and actual request verification |
| 24 | Partial | Reference lookup, local reference persistence, polling/cancel controls; cross-device discovery and streaming absent |
| 25 | Partial | Authorized cloud catalog and existing local episode ID; live validation |
| 26 | Partial | Revision-checked manifest and analysis; live track/timeline identity |
| 27 | Partial | Coverage and existing transcript result display; full word-level verified mapping |
| 28 | Partial | Prior references and results, scoped chat context; backend retrieval acceptance |
| 29 | Partial | Display approved backend preferences; actual learning validation |
| 30 | Partial | Existing reversible local caption cut integration; arbitrary cloud-to-local edit-plan mapping deferred |
| 31 | Partial | Local caption search and exact cue cuts; word-level selection deferred |
| 32 | Partial | Existing ranked backend highlights and coverage; full episode quality acceptance |
| 33 | Partial | Exact approval, per-reel progress and cancel/retry; actual multi-reel render |
| 34 | Partial | Camera evidence and plan prompts; live speaker mapping and visual output |
| 35 | Partial | Pacing/cleanup prompts and reversible cue cuts; verified filler detection |
| 36 | Partial | Enhancement plans and verified output preview; actual audio enhancement acceptance |
| 37 | Partial | Capability-aware request prompts and verified output preview; actual visual support/acceptance |
| 38 | Partial | Timed transcript results and caption request prompt; word timing/preset editor verification |
| 39 | Partial | Production prompt presets, no fixed intro/outro; configurable media asset presets remain |
| 40 | Partial | Source diff and isolated browser component; full production acceptance pending |

Do not merge or ship until normal desktop checks and authorized live acceptance pass. Keep exact episode identity and source revision binding, existing recording/capture and save pipeline, offline operation, no added dependencies, and no fabricated AI outputs.
