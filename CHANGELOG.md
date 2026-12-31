# Release notes

Changes that matter to people using Circe. **Unreleased** changes are in the
repository but are not yet included in a published installer. Download released
builds from [GitHub Releases](https://github.com/SaraJo/circe/releases).

## Unreleased

### Fixed

- Personal memory now checks each proposed claim against its quoted evidence
  before saving or replacing a fact. Prior memory values, Circe context frames,
  and Hermes Telegram-origin metadata are excluded from personal extraction.
  The safeguards apply to both Hermes and FreeHand conversations; existing
  memories remain available for review.
- Personal-fact extraction captures biographical facts and facts within requests
  instead of silently treating them as ineligible. Local-model checks now probe
  a biographical fact inside a request as well as a simple preference.
- Attachment Remove buttons respond to mouse clicks instead of dragging the tile.

### Added

- Hermes agent tiles have a read-only **Cron jobs** tab showing schedules, task
  instructions, latest outcomes, failure details, and overdue jobs.

- Change the provider and model for the active chat from each tile’s header.
  FreeHand model switching requires the included optional ACP adapter patch and
  supports models within the conversation's configured connection.

- Choose Hermes or experimental FreeHand per agent from the tile header. Run
  both harnesses side by side, with separate conversation tabs and shared Circe
  identity and memory. FreeHand requires its own installation and login on macOS
  or Linux and runs commands without tool approval prompts.
- Optional personal-fact capture from new Telegram direct messages in local
  Hermes history, with restart catch-up, source labels, and capture status in
  Memory. Existing history, groups, bot replies, and scheduled jobs are excluded.
- Structured task checkpoints with source citations, original-message search,
  and a **Context used** inspector. Task history follows handoffs, remains scoped
  to each agent, and can be disabled or deleted from Memory. Supported Hermes
  sessions receive read-only source search and lookup tools without permanent
  configuration changes.
- Automatically remember durable personal facts across Circe conversations with
  local Ollama extraction and embeddings and a local SQLite vector store. Use
  **Memory** in a tile to check models, review sources, search, edit, forget, or
  disable memory. See [local memory setup](docs/USER_MEMORY.md).
- Retry missed or denied tool approvals from their resolved card, asking the
  agent to try again with a fresh approval request.
- Attach local files with the attachment button or drag and drop. Non-image
  attachments show their filename and give the agent a local path to read;
  images retain their previews. Select or drop multiple files and images, add
  more before sending, and remove individual attachments.

## 0.2.12 — 2026-09-26

**macOS beta and Windows experimental beta.** [Downloads and full release notes](https://github.com/SaraJo/circe/releases/tag/v0.2.12).

### Added

- Choose **YOLO this task** on a tool approval to approve subsequent actions in
  that conversation automatically. A visible indicator stays on until the task
  finishes, fails, disconnects, or you send a new message. Consent is never saved
  for another task or conversation.

### Fixed

- Opening a conversation with **+** or **Cmd/Ctrl-T** focuses the message box so
  you can start typing immediately.
- Agent tiles keep stable native window titles containing their profile and
  character names, making them easier to identify in window tools.
- Linux menu bars stay hidden until requested when running from source. Linux
  does not have a supported public installer.

- Installers include only production build output, excluding leftover local
  preview and media-editing files.

### Documentation

- Refreshed the README with a captioned workflow demo, download buttons, and
  navigation links.
- Added dedicated installation and onboarding guides.
- Started this changelog to distinguish upcoming changes from shipped builds.

## 0.2.11 — 2026-09-22

**macOS beta.** [Download and full release notes](https://github.com/SaraJo/circe/releases/tag/v0.2.11).
Windows users should use the installer attached to 0.2.10.

- New conversations appear immediately with a “Starting…” label. Messages typed
  during startup wait for that conversation; failed startup restores the previous
  tab and identifies unsent messages.
- Follow-up messages interrupt the active turn before starting the replacement.
  Rapid corrections and image attachments are preserved while other conversations
  continue independently.
- Circe no longer expires approval cards after 60 seconds. Cards close when their
  work is interrupted, the turn ends, or the connection closes. Some Hermes
  versions still impose their own timeout.
- Added conversation image attachments and synchronized renamed agent identities
  with Hermes personas.
- Added session-creation timing logs for troubleshooting.

Hermes is installed separately. Interrupting a running tool may take time.
This Mac beta is unsigned and unnotarized.

## Earlier releases

See [0.2.10](https://github.com/SaraJo/circe/releases/tag/v0.2.10) for its release
notes and the Windows beta installer.
