# Hermes Cron inspector

The owner authorized carrying the existing read-only Cron inspector onto current main and opening a PR without merging. Preserve the original checkout and all other worktrees; its 12-file snapshot is backed up under ignored `.superpowers/cron-source-backup` with SHA-256 hashes and the tracked patch.

## Approach

Reuse the existing profile-local JSON reader and separate inspector tab, integrating with current model/harness controls. Hide and close the inspector on FreeHand tiles and reject its IPC requests there. A fleet dashboard or schedule editor would expand the approved scope and is excluded.

## Behavior and boundaries

Show task instructions, schedule, last/next run, outcome, failure streak, pause/run/delivery errors; sort failures and overdue jobs first. Mark scheduled jobs overdue after 15 minutes. Refresh every 30 seconds only while the inspector and document are visible, and on demand. Opening/closing the inspector must not create/switch an ACP session, interrupt a reply or erase a chat draft. Use text nodes for store content. Resolve profiles from the sending tile, never renderer-supplied IDs, and reject unknown senders and non-Hermes tiles before reading. Latest recorded outcomes are available, not a full history or job editing.

## Validation

Carry existing seven synthetic tests; add sender/harness isolation and refresh/tab regressions. Run typecheck, full unit suite, production build, macOS packaging, and offline Electron smoke with temporary Hermes home and synthetic ACP, no credentials or personal data. CI verifies Windows packaging; actual Windows desktop behavior remains a platform limitation.
