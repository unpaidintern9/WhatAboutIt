# Studio Sprint 27 handoff — PARTIAL / not release-qualified

Date: 2026-12-04. Repository: unpaidintern9/WhatAboutIt.
PR: https://github.com/unpaidintern9/WhatAboutIt/pull/106 (draft).
Branch: feature/studio-sprint27-intelligent-editing.
Verified starting main: df20498e44b06e18bd002a55870a3ba7cd67158a (PR #105, released v0.2.100).
Implementation ending SHA: 87fcf60352a18748ed8ddd1ce8b9427a503379f5; tree: 192bd7f9beceda3395e60fa471c4117bf05bef74. This handoff is a subsequent documentation commit; the PR records the exact current head.
Previous production Windows release run 47368052340 completed successfully. This is baseline evidence only, not Sprint 27 evidence.
Sprint 27 workflow 47374110747 (Verify studio change, implementation head) observed queued, no conclusion. See https://github.com/unpaidintern9/WhatAboutIt/actions/runs/47374110747 and PR checks for current status. Documentation commit may supersede this run.

## Contract blocker
Requested package: whataboutit-web-studio-ENGINEERING-POLICY-CUMULATIVE.zip. Found in Library but both raw-byte materialization attempts denied (no authorized raw-byte materialization path). No package contents, checksums, schema or source commit verified. Requested backend source 1a4f74486d1b59480d9aebd1454db0e19bca4c5a remains user-reported. No guessed API fields or admission/sponsorship changes. Reattach ZIP directly to an implementation session and verify its manifest before changing backend integration. Independent local changes were intentionally completed rather than stopping the entire sprint.

## Task ledger
PASS means the stated narrow synthetic/source acceptance passed; it does not imply installed Windows, real footage, or release acceptance. PARTIAL means useful changes but task acceptance incomplete.
| Task | State | Evidence / outstanding |
|---|---|---|
| 101 Baseline and contract | PARTIAL | Main, release and prior PR verified; ZIP unavailable. |
| 102 Engineering inference policy | BLOCKED | New backend schema/fixtures not accessible; existing policy unchanged. |
| 103 Independent availability | BLOCKED | Existing offline quick editor retained; new conversation/media policy split not implemented. |
| 104 Sponsorship and refresh | BLOCKED | Sponsorship contract unavailable; existing authentication, refresh and retry behavior unchanged. |
| 105 Conversational local editing | PARTIAL | Up to eight typed clauses, all-or-nothing parsing and existing verified plan flow; no general model orchestration. |
| 106 Episode context | PARTIAL | Clear typed inputs on episode change; scope local reel results to episode/session. No new cloud context bridge. |
| 107 Transcript edits | PARTIAL | Unique exact saved-caption match with real source ticks; ambiguous matches rejected. No semantic topic/pause editing. |
| 108 Moment discovery | PARTIAL | Exact saved-caption candidate matching, deduplication and bounded results; no semantic humor ranking or model judgment. |
| 109 Multi-reel batch | NOT RUN | No batch plan, approval or execution; individual exports only. |
| 110 Conversational revisions | PARTIAL | Eight session result references and non-overwriting exports; no conversational revision command or artifact re-edit. |
| 111 Speaker direction | PASS | Adaptive acoustic thresholds, relative dominance, spike suppression, minimum dwell, synthetic behavior assertions. Not a certified diarizer. |
| 112 Multi-camera layout | PASS | Exact synthetic independent red/blue stack and green wide source, preserved manual modes and frame timing. Real footage quality pending. |
| 113 Face framing | BLOCKED | No verified face observations or tracking implementation; existing manual crop preserved. |
| 114 Reaction shots | BLOCKED | No verified reaction evidence/semantic classifier; do not invent cues. |
| 115 Audio enhancement | PARTIAL | Bounded per-source gain, existing continuous mix, synthetic tone/continuity/peak checks; no new denoiser or perceptual loudness acceptance. |
| 116 Visual enhancement | PARTIAL | Bounded saved brightness in reel graph, measured pixel change; no professional exposure/contrast/saturation/color matching. |
| 117 Captions | PARTIAL | Existing caption burn-in verified on short fixture, exact caption edits tested. No comprehensive professional wrapping, safe-area, word timing acceptance. |
| 118 Safety and reversibility | PARTIAL | Guard concurrent prepare, source/draft/episode/plan rechecks before publication, unique exports. No durable undo, restart recovery or cross-process CAS qualification. |
| 119 Unified UI | PARTIAL | Compact candidate finder and previous reel panel; no fully unified intelligent assistant. |
| 120 Verification and handoff | PARTIAL | Isolated source tests and synthetic FFmpeg passed; full PR workflow, Windows packaging/install, live account and real-media acceptance outstanding. |

## Changed application files
- app/src/shared/studio-ai-v26-request.ts — bounded typed multi-clause parser; quoted caption handling, exact unique lookup and 90kHz source intervals. Existing native authorization/validation remains authoritative.
- app/src/shared/studio-ai-reel.ts — caption candidates, adaptive acoustic direction and validated saved gain/brightness filters. Caption candidates rank literal exactness then source time; single cues only, 2–120s, non-overlap, max 8; outward 100ms snap. Longer caption text can be rejected safely by existing burn-in validation.
- app/src/shared/studio-ai-reel-types.ts — optional gain and brightness are source-check values included in the plan hash.
- app/src/shared/studio-ai.ts — scoped session reel receipt array.
- app/src/main/studio-ai-reel-service.ts — saved treatments, exact approval, concurrent prepare rejection, eight recent session refs, publication rechecks and independent output files. Old results remain on disk; no durable history claimed.
- app/src/renderer/components/StudioAiReelPanel.tsx — literal caption search, recent results, treatment display and episode reset.
- app/src/renderer/components/StudioAiVerifiedPlan.tsx — combined requests and clearing old episode request text.
- app/src/renderer/components/StudioAiLocalChat.tsx — clear stale episode message.
- app/src/shared/studio-ai-reel.test.ts — direction, candidate, treatment and filter assertions.
- app/src/shared/studio-ai-local-planner.test.ts — multi-clause, exact quoted caption, ambiguous/unsupported/stale cases.
- app/src/main/studio-ai-reel-runtime.test.ts — decoded audio continuity and intended tone-ratio assertions alongside original strict pixel checks.

## Actual verification and limitations
Direct Git clone could not resolve github.com from Linux sandbox; repository changes were committed and read back using connected GitHub. Two actual shared files retrieved byte-for-byte and checked via git hash-object:
- studio-ai-v26-request.ts: f00c8ef7ce40af3fbb635905062f74e8fb7d2679
- studio-ai-reel.ts: 41264a4ed0aa57f74fe3c4861b92f705d7920ccd
These match the implementation commit. Minimal declaration stubs for unavailable full-project dependencies mean this is not a full project typecheck.

Actual commands run in isolated verification directory:
- git hash-object studio-ai-v26-request.ts studio-ai-reel.ts — matched both GitHub blobs.
- tsc --strict --target ES2022 --module commonjs --outDir out studio-ai-v26-request.ts studio-ai-reel.ts — PASS (TypeScript 5.8.3).
- node verify.cjs — 11/11 grouped assertions PASS (Node 22.16.0).
- node render-check.cjs — PASS with Linux FFmpeg 7.1.5. Harness invokes compiled reel module's actual filter graph, generating synthetic sources (not full Electron/native service integration).
- FFmpeg extracted frame 45 at 540x960; inspected short burned-in caption 'Both speakers'.

Synthetic evidence: source range 0.5–3.5 seconds; output 1080x1920 H.264, 90 frames, 30 FPS, AAC 3 seconds; decoded 144384 audio samples. Independent red/blue stacked layout and actual green wide camera at checked frames 0/15/29, 30/45/59, 60/75/89. Gain 0.5 and 1.5 gave measured frequency amplitude ratio 3.00304795:1. RMS at 1s and 2s transitions ~0.05194 and 0.05195; peak ~0.09167 both. Source red RGB [253,0,0] became [255,11,12] with +0.05 brightness. All five input SHA256 hashes unchanged; output SHA256 d55dcd508683647b0626aef296e4f3679ea0a4b07e466f1689c4b9c1d02a380b. Full decode successful. No real-person visual or listening quality assertion.

Hosted verify-pr.yml Windows: npm ci; npm run verify; npm run build; npm run verify:media-runtime. verify includes lint, typecheck, tests and JSON/theme/plugin/docs/architecture/accessibility validators. Ubuntu collaboration job: npm ci --no-audit --no-fund; npm run check; npm run test:runtime. These are hosted checks, not claimed run locally. Workflow does not package Windows installer. Do not trigger release workflow for qualification without release authorization.

## Boundaries and decisions
No main merge, deployment, version bump, website or backend changes, new paid provider, external model call, media upload or recording engine replacement. Existing recording, editor, review timeline, native approval/owner checks, original source protection and cloud paths kept. Local text interpretation is deterministic grammar, not LLM inference. Existing offline quick editing independent of cloud; verified reel/local plan path still uses existing authenticated authorization. Adaptive acoustic heuristics can misidentify steady quiet speech; require review. Gain 0.5–2.0 and brightness -0.1 to 0.1 fail closed rather than silently clamp; a draft outside bounds may be held even if previously renderable. No automated face tracking or reaction recognition. No durable result indexing beyond session. No dependency manifest changes or incremental paid inference; normal GitHub CI may consume runner minutes.

## Real-footage acceptance checklist — all pending
Use an authorized completed episode locally on Windows after hosted verification and authorized test build; do not upload raw footage to test.
1. Record exact release/test build and hashes of original camera/mic recordings before any editing.
2. Open episode; test natural-language requests and exact supported local multi-operation plan; unsupported requests must fail safely.
3. Locate an engaging real 15-second moment; compare actual transcript and selection. Literal finder is not a semantic ranking engine.
4. Render a speaker-directed portrait reel; compare cuts to actual speakers and review framing.
5. Verify stacked independent camera feeds and actual wide camera, including transitions and no duplicated camera substitution.
6. Inspect caption placement, readability, repeated words, long cues, timing and mobile safe areas.
7. Listen for level balance, clipping, noise, distortion and seamless audio across cuts. Inspect lip sync on actual footage.
8. Try conversational revisions; record current unsupported behavior. Manually prepare a distinct approved plan without overwriting an earlier result if needed.
9. Produce distinct individual qualifying reels, inspect history and independent files. Batch flow remains not implemented.
10. Rehash every original after completion; verify unchanged. Exercise cancellation, stale plan and concurrent prepare; do not claim cross-window/restart/durable undo coverage until tested.

## Rollback and continuation
Keep v0.2.100 on production. Close or abandon draft PR #106 for rollback; no production action required. If continuing, preserve the branch and revert specific feature commits if necessary; never reset main. First restore the exact cumulative backend package bytes and verify checksums. Then implement policy/sponsorship and independent admission, general conversational orchestration, semantic candidate ranking, batch and revision flow, validated visual observations, professional treatment/caption controls and durable undo. Run full hosted checks, Windows build/install and authorized real-footage acceptance before any merge/release decision.
