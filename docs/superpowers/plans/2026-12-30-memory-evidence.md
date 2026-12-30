# Memory evidence implementation

Spec: ../specs/2026-12-30-memory-evidence-design.md

1. Add failing synthetic tests for exact-but-unrelated quotes, unchanged prior
   evidence on rejection, fail-closed acceptance, and capture input normalization.
   Files: test/memory.test.ts; new test/memoryInput.test.ts; test/telegramMemory.test.ts.
   Verify RED with scoped Vitest runs.
2. Implement capture normalization in src/main/memory/input.ts and service.ts.
   Implement separate evidence acceptance in ollama.ts, preserving local-only
   requests, exact quote validation, bounded candidates, and correction keys.
   Verify GREEN with scoped tests, including existing readiness-probe mocks.
3. Add live Ollama regressions with synthetic existing memories and unrelated
   requests, corrections, negation, and wrapped gateway input. Update USER_MEMORY,
   CURRENT_BUILD, and Unreleased release notes with behavior and limits.
4. Run typecheck, full Vitest, production build, opt-in memory and FreeHand tests,
   and docs checks. Review the complete diff independently before completion.

Review focus: rejected claims must not update old evidence; prior values must not
reach extraction or acceptance; uncertain/negated/hypothetical text must retain
its meaning; malformed gateway frames must not produce facts; rejected Telegram
messages must advance once while failed acceptance must remain retryable.

Execution: implement in the existing isolated Brain worktree. The user's
"Let's do that" authorizes this scoped bug fix and its regression tests.

Execution evidence: initial regressions failed before implementation; the
accepted-ID batch gate then failed live negation, third-party, and hypothetical
checks. Ruling: use independent three-way verdicts per claim, without attribute
names or previous values in the evidence check, because the simpler inference
task performs better in local probes. Cost: up to six additional local requests.
Review correction: include the proposed attribute key so supported claims cannot
target an unrelated stored attribute. Share one 60-second monotonic budget
across extraction and all checks; both changes have regressions watched RED.

Final validation: 818 standard tests passed (19 opt-in tests skipped in the
default run); all 18 live Ollama regressions and the installed FreeHand live
test passed separately. Type checking, app build, docs checks, and the real local
readiness probe passed. Independent code review has no remaining material
findings. Independent synthetic Electron Memory-window evaluation passed at
760x740 and 540x500 outer sizes, including rejected/accepted capture, verifier
errors/recovery, exact evidence, search, editing, deletion, and keyboard focus.
