# Hermes Cron Inspector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Carry forward the approved read-only per-agent Hermes Cron tab and open a reviewable PR without merging.

**Architecture:** Read profile-local JSON through sender-scoped main-process IPC. Keep inspector state separate from ACP conversation state; gate it on the active harness.

**Tech Stack:** Existing TypeScript, Electron, Vitest; offline Electron smoke.

**Spec:** ../specs/2026-12-22-hermes-cron-inspector-design.md

## Global Constraints

- Preserve all original checkout files; retain backup and verify their hashes/status at completion.
- No sharing changes, real Hermes data, real provider calls or merge.
- Hermes-only; 30-second visible refresh, 15-minute overdue threshold.

## Review Focus

- Unknown/FreeHand sender must not read a Hermes store.
- Malformed/unreadable store must show an error, not an empty success.
- Returning to chat during streaming preserves the active session and draft.
- Hidden/closed inspector must stop refreshing; harness change closes stale content.
- Task instructions/errors are text, never interpreted as markup.

## Task 1: Reader and IPC boundary

Files: src/main/cron.ts, src/shared/cron.ts, src/main/index.ts, src/preload/tile.ts, test/cron.test.ts.

- [x] Carry the existing seven tests and add unknown-sender/FreeHand isolation assertions; observe red.
- [x] Carry the reader and shared outcomes; implement sender/harness gate returning CronSnapshot and wire tile:cron.
- [x] Run targeted tests, then typecheck.

## Task 2: Inspector and current harness/tab integration

Files: src/renderer/tile/cron.ts, main.ts, index.html, tile.css; offline smoke script and synthetic fixture.

- [x] Carry the original inspector and adapt current model/harness tab integration.
- [x] Exercise real renderer via offline Electron smoke: loading, populated ordering/instructions, empty/error, refresh, chat/new tabs, FreeHand control hiding and IPC denial, close/hidden refresh lifecycle, literal untrusted text.
- [x] Fix any observed failures with regression assertions and rerun.
- [x] Carry narrow usage/changelog/current-build documentation.

## Task 3: Verification and PR

- [x] Run full suite, typecheck, production build, offline smoke and macOS packaging.
- [x] Verify original checkout snapshot, review final diff, commit and push feature branch.
- [ ] Open PR with current validation evidence, inspect CI/review and resolve scoped failures; do not merge.
- [x] Link Steven item 2 if it is the intended item, otherwise report this dispatch for linking.

## Execution evidence

- Fresh-main baseline: 796 passed, 10 skipped.
- Existing seven Cron tests passed; three new sender/harness boundary tests failed before the gate was added, then all ten passed.
- Full suite: 806 passed, 10 skipped; typecheck and production build passed.
- Offline Electron smoke: nine scenario groups passed with no renderer errors; every run creates and deletes its own credential-free Hermes home and Electron userData, disables memory, and checks its synthetic persona remained unchanged.
- The first smoke harness-switch assertion targeted the old window; existing TileRegistry intentionally replaces it. The smoke now follows the actual replacement window; no production change was needed.
- UI smoke uses a POSIX synthetic executable launcher and is supported on macOS/Linux, not Windows. CI covers Windows unit tests and installer packaging; a real Windows desktop check remains unverified.
- No helpers were dispatched, following the owner's worker constraints. Final review is an inline diff review plus GitHub checks/feedback, not an independent agent review.
- Unsigned Apple Silicon DMG packaging passed; ASAR inspection confirms Cron IPC/renderer are bundled and the Playwright development dependency is excluded.
- Source preservation check passed: original HEAD, complete dirty status and SHA-256 of all 12 backed-up files are unchanged.
- Steven item 2 already contains dispatch ctx_724fabbe91a5; add the PR link to that item after creation.
- Item linking was refused by the CLI because only Steven's own bot chat can write items; coordinator was given `pr:SaraJo/circe#9` and dispatch `ctx_724fabbe91a5` for item 2.
- Windows CI caught the new screenshot missing from the explicit image allowlist. Reproduced locally after the image was present in docs; added the specific synthetic screenshot with its provenance (no wildcard exemption or relaxed policy). The initial full local suite preceded the final screenshot copy.
