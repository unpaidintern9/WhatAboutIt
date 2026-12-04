# Studio Sprint 29 — desktop editing recovery (tasks 121–140)

Date: 2026-12-04. Status: PARTIAL; do not merge or release without exact-head CI and installed Windows acceptance. Existing draft PR: https://github.com/unpaidintern9/WhatAboutIt/pull/106. Starting head d986487a5a49c7ec83f1691889eecb058fc1e77e; main remains df20498e44b06e18bd002a55870a3ba7cd67158a (v0.2.100). Intermediate implementation commits 8128908fc8d6821c6ae88cb5e11c5af2bff49c83, 5e28365a38aac8d95a13ac932582adb6ec31498b, b69419e4868cd3bf84130b34e8ccd7b752e7831d. Final branch SHA is the PR head including this handoff.

Morgan reported that she cannot edit with the desktop AI. We do not have her exact input, installed version, error, episode inventory or Windows machine. Source audit found Review defaulted to cloud chat, local verified operations asserted unrelated cloud pending state, limited grammar, native source/save and sign-in gates, and no canonical receipt check. These are concrete source findings, not proof of her specific failure.

## Task ledger
| # | Status | Actual work / acceptance boundary |
|---|---|---|
|121|BLOCKED|Cannot reproduce Morgan's installed failure without her version/request/error/authorized episode. Capture the failure before declaring recovery.|
|122|PASS|Traced current Review, cloud/local routing, native proposal, approval, apply, save queue, and reel pipeline.|
|123|PARTIAL|Local Review defaults to quick edit, polling paused in local view, no unrelated pending cloud-job assert in verified local prepare/approve/reel commands. Signed-in native owner check and concurrent in-flight serialization preserved.|
|124|PARTIAL|Automatically selects local editing for the current episode, resets on episode switch, shows episode identity; installed UI pending.|
|125|PARTIAL|Shows actual missing/load/capture/save blockers and suggests only recorded camera/mic pairs, explicit sync confirmation. Imported/source aliases still held.|
|126|PARTIAL|67/67 package hashes verified; 7 exact canonical runtime module blobs vendored; native prepare/approve and saved receipt validation added. Windows byte integrity and full integrated checks pending.|
|127|PARTIAL|Portable Sprint 28 bridge rebased to newer canonical modules, 34/34 Node tests passed. Live Qwen source/consent endpoint unavailable; no automatic upload or invented API.|
|128|PARTIAL|Local editing opens by default; conversational reel intent routes to existing renderer panel. Cloud chat remains an explicit separate mode.|
|129|PARTIAL|Deterministic selected/explicit range cut and real volume, quoted multi-clause edits; unsupported creative requests held.|
|130|PARTIAL|Existing timeline and save queue reused, live revision and receipt checks, applied/saving/saved/failed display and explicit save action. Durable reopen/installed acceptance pending.|
|131|PARTIAL|Literal multi-cue caption context near requested duration, no removed/duplicate windows. Not semantic full-episode humor ranking.|
|132|PARTIAL|Natural reel request opens exact source-range workflow; review, sync and native approval still required. No unreviewed automatic render.|
|133|PARTIAL|Existing adaptive acoustic direction retained, updated canonical camera module included for profile validation; no validated speaker diarization integration.|
|134|PARTIAL|Existing independent two-camera stack and real wide preserved; source pair suggestions and exact revision layouts. Real-footage sync pending.|
|135|BLOCKED|No validated local face observations/detector. Manual crop remains; no claim of auto tracking.|
|136|PARTIAL|Real local gain updates, previous bounded two-mic mix and limiter preserved; no new advanced denoiser or listening acceptance.|
|137|PARTIAL|Canonical caption editorial concerns included in exact reel plan, review-only. Existing brightness/gain and caption render retained, no word rewrite or professional color claim.|
|138|PARTIAL|Reviewed non-overlapping clip queue, per-item exact approval; prior reel revision metadata, source/draft/owner/hash checks at prepare/render, non-overwriting outputs. Not atomic automated batch or durable cross-restart reel index.|
|139|BLOCKED|No installed Windows or actual podcast footage. Hosted verification is separate.|
|140|PARTIAL|Existing draft PR and handoff updated. Main/release unchanged; exact-head checks and owner authorization required.|

## Contract custody / engineering decisions
Backend cumulative Sprint 27 package source c00fee00c169506ef50c00773182614ab4a6e149, backend version d9bbb9bc-e53f-4622-b50f-14e2a9d2648e, verified 67/67 internal hashes. Seven exact upstream .mjs files stored under app/src/shared/vendor/studio-sprint27 with checksum gate and LF checkout pin; TypeScript declarations are app adapters. Native local plan retains incumbent timeline validator in addition to upstream validator; canonical receipt hash uses upstream key sorting. Local history ID is encoded as a safe opaque receipt reference; session Undo remains unchanged. Saved receipt rehashes sources before acceptance. No source file uploads, no additional paid inference, no backend deploy or new model, no recording engine changes. No permanent intro/outro. Source range cuts are non-destructive, not destructive deletion.

## Verification
Previous pre-Sprint-29 head d986487a passed hosted run 47380309325 including verify, build, media-runtime and collaboration job. Sprint 29 run 47382827129 observed in progress. Canonical integration run 47383758945 failed before lint at raw byte checksum on Windows; blob SHA verified exact, line-ending conversion suspected. Subsequent intermediate run 47384376501 also failed. This handoff commit pins vendor .mjs text eol=lf; local Git autocrlf=true checkout test preserved exact SHA256. Do not claim the corrected hosted run has passed until checked. Exact package fixture test with actual canonical validator confirmed normalized local production profile equality, precise 90kHz conversion and SAVED receipt validation with opaque Undo id. Rebased portable bridge: node --test tests/*.test.mjs, 34 passed. Main's full test suite/Windows installer not run locally (direct Git clone DNS unavailable). CI runs npm ci, npm run verify (checksum, lint, typecheck, tests, validators), npm run build, npm run verify:media-runtime; actual installed acceptance and packaging pending. No assertions removed.

## Morgan's required reproduction and acceptance
1. Record installed version, episode name/id and whether native or imported recording, exact message, on-screen error/disabled control, save status, whether local/cloud mode. No credentials, no raw media upload.
2. On a qualified Windows test build, open a completed native episode in Review and open AI. Verify local editor is default with correct title, media readiness, no cloud login needed for quick edits.
3. Select 3–5 seconds on program timeline. Send "remove that part". Review exact 3–5s proposal; apply; verify cut in existing timeline, save message, Undo; re-open and verify accepted draft revision. Compare original hashes before/after.
4. Send "turn down the guest mic" using a ready unmuted microphone; inspect volume changed not noise reduction. Combine with a cut and verify grouped Undo. Test unsupported, ambiguous or stale requests, no destructive execution.
5. Sign in for verified plans and reels. Existing authenticated project/session must remain valid. Ensure unrelated pending cloud job does not block local work except actual concurrent in-flight request/active capture. Verify native approval and canonical SAVED receipt. Save/repair failure must be visible. Do not disable recording guards.
6. Ask "make a 15-second reel". Select a real retained source range or search exact transcript context; confirm recorded camera/microphone pairings and sync. Review plan, approve native render, play output. Check actual lip sync, framing, continuous audio and captions; verify original file hashes unchanged.
7. Request "make it 10 seconds" or "show both of us" against the actual prior verified reel. Verify original remains, new distinct output and parent reference, unchanged unrelated mappings. Queue distinct candidate ranges; individually approve; test cancel/retry, stale source, foreign episode, missing artifact.
8. Record all observed failures, paths and actual statuses, do not claim real footage or creative semantic acceptance from synthetic results.

## Next actions / rollback
Keep PR #106 draft until final exact-head CI passes and Morgan's actual workflow is reproduced and accepted. Close or revert feature commits to abandon; production v0.2.100 remains unchanged. Existing backend runtime source is on the external Work volume; connect the rebased bridge to actual consent/registered draft and existing Qwen runtime separately. Do not create a competing backend or claim semantic highlight ranking, face tracking, advanced audio/visual quality, automatic batch or durable Undo acceptance. No merge, version bump or release without separate authorization.

## CI failure follow-up
Run 47382827129 completed with 620/622 tests passing; all other failures were existing recording recovery (40 s timeout, observed 40.180 s) and full-budget diagnostics ZIP (5 s timeout, observed 7.535 s). On pre-sprint run 47380309325 the same tests took 5.946 s and 0.584 s respectively. Both files are unchanged from main apart from this targeted test-only time allowance: 90 s for three actual FFmpeg capture/finalize cycles and 30 s for the full 24 MiB diagnostics ZIP fixture. Every assertion, input and production implementation is retained; no retries, skips, global timeout changes or gate bypass. Runs 47383758945 and 47384376501 failed the canonical integrity gate; LF-pinned commit ed6a6061f423d4958a3a44d20e3ab4fe3290ebb7 corrects checkout byte preservation; all seven upstream SHA256 and Git blob values independently rechecked. Final exact-head hosted qualification still required.
