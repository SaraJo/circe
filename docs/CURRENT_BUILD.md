# Circe: Current Build

**This is the authoritative product and implementation summary.** The dated
documents under `docs/superpowers/` and `docs/build-decision-record-2026-08-14.md`
are historical records. They explain earlier decisions but are not a backlog
and must not override the checked-in code or this document.

## Product

Circe is a small macOS desktop companion for Hermes. It can create a themed
coordinator for a new setup or adopt an existing Hermes fleet, then gives each
usable profile its own lightweight conversation tile.

Hermes remains responsible for profiles, onboarding queries, avatar generation,
and Telegram. Each tile can select Hermes or experimental FreeHand for its
conversations, with that harness owning provider authentication, sessions, and
tool execution. Circe owns onboarding, desktop windows, presentation, and the small amount
of state needed to reopen a conversation. Circe also owns an optional local
personal-fact store shared by its tiles; Hermes memory remains independent.
It also keeps agent-scoped task history, cited checkpoints, and context receipts
for new conversations captured while memory is enabled.

## What works now

- Detects Hermes and whether a model provider is available.
- Keeps the opening explanation on screen until the user explicitly starts the
  setup review.
- Onboards the default profile from a fandom or universe chosen by the user.
- Detects unadopted existing fleets and inventories them without writing.
- Includes Hermes's root `default` agent in an adopted fleet even when its
  existing `SOUL.md` has no Circe-style H1 heading.
- Lets the user choose which existing agents receive Circe tiles without
  deleting or modifying excluded Hermes profiles.
- Can propose role-aware fandom names and palettes for the selected fleet in one
  model call. Tile inclusion is chosen first; every suggestion then has its own
  keep-or-use control. Profile ids stay fixed, and each changed `SOUL.md` is
  backed up before its heading changes.
- Lets an existing user keep every name, install orchestration on one chosen
  agent, create a separate cloned coordinator, or skip orchestration.
- Provides **Circe → Run Onboarding Again…**, with confirmation and a timestamped
  setup-record backup, so fleet visibility, identities, and coordinator choice
  can be revisited without deleting agents, conversations, or tab history.
- Writes the coordinator persona and installs the `circe-orchestrator` skill.
- Turns portraits into tightly face-focused, higher-contrast 32×32 pixel-art
  avatars while preserving source and treatment provenance, and lets users
  click any tile avatar to replace it with a local PNG or JPEG.
- Resolves avatar-only full names and validated Fandom pages for retained
  agents without renaming them, then tries exact page and name aliases when a
  single Fandom title has no usable portrait.
- Installs a Circe operating reference with that skill, covering automatic tile
  discovery, profile file locations, theming, private state, and troubleshooting.
- Records the chosen orchestrator separately from the foreground tile and safely
  refreshes unchanged Circe-managed skill/reference files on later launches;
  customized copies are preserved.
- Opens existing usable profiles as separate themed desktop tiles.
- Notices profiles created while Circe is running and opens their tiles.
- Streams messages and tool activity through Hermes or FreeHand ACP. Select a
  harness per agent from its tile header while idle. Both can run side by side;
  switching preserves separate backend tabs. Existing agents default to Hermes.
  FreeHand uses its own installation, model configuration, and credentials on
  macOS/Linux. Its tile explicitly shows that commands run without approval
  prompts. Native Windows retains Hermes. See [setup](../README.md#experimental-harness-choice).
- Saves original user and assistant text in agent-scoped task history and builds
  local structured checkpoints with cited sources. Handoffs link continuations;
  blank tabs start separate tasks. **Context used** exposes the context supplied
  for a turn, and **Memory → Task history & context used** provides checkpoint
  review, source search, exact message viewing, and task deletion.
- Supplies read-only `search_context`, `read_context`, and `task_checkpoint`
  tools through an authenticated loopback MCP endpoint passed to Hermes at
  session creation/restoration. Older Hermes versions that reject the MCP
  configuration fall back to normal chat. No permanent Hermes configuration is
  changed. Task capture and lookup can be disabled in Memory settings.
- Automatically extracts durable personal facts from new user messages using
  local Ollama models, stores facts and vectors in SQLite, and recalls relevant
  context across its tiles. A separate local evidence check gates new facts and
  corrections; prior fact values and recognized host metadata are excluded from
  extraction. This shared path applies to Hermes and FreeHand. Existing saved
  facts remain available for review and are not automatically rewritten.
  The **Memory** button and **Circe → Memory…** window
  let users review sources, edit, search, forget, and disable memory. Local
  models require setup; see [personal memory](USER_MEMORY.md).
- Shows the active conversation model beneath each agent name and offers a model
  picker when its harness advertises choices over ACP. Switching while idle
  applies to the active conversation. FreeHand requires the optional
  [ACP model-selection patch](FREEHAND_MODEL_SWITCHING.md), which supports models
  within the session's configured connection.
- Gives each tile a persistent conversation tab strip when Hermes supports
  session loading: create blank tabs, replay earlier tabs, and close Circe's
  bookmark without deleting the Hermes conversation. New conversations take a
  short tab name from the first user prompt and retain it across launches.
  Context handoffs retain the topic with numbered continuation names such as
  `Plan the garden · 2`; older unnamed chats use a handoff excerpt.
  A new tab can start while another conversation processes a turn; replaying,
  closing, and clearing existing tabs still wait for outstanding turns to finish.
  Approval cards name their conversation and remain visible across tab creation.
- Shows friendly tool labels instead of raw tool-call identifiers.
- Opens a read-only **Cron jobs** tab from the clock button on Hermes tiles.
  Reads that profile's Hermes cron store, showing schedules, last and next runs,
  latest outcomes, failure streaks, and recorded run or delivery errors.
  Overdue active jobs and failures appear first. Refreshes every 30 seconds
  while visible, or on demand, without changing the agent's conversation.
- Presents an inline permission card when Hermes asks for approval.
- Supports allow-once, allow-for-session, and deny; it never selects permanent
  approval options. Missing UI, malformed requests, timeout, and window close
  all fail closed.
- Builds an Apple Silicon `.app` and `.dmg`.
- Includes an experimental Windows x64 NSIS installer configuration, native
  Hermes path discovery, and Windows CI. Runtime validation on Windows is
  still pending; see [WINDOWS.md](WINDOWS.md).

## Deliberate boundaries

- No fleet dashboard, global command bar, or in-app profile editor.
- No persistent Circe permission mode. Hermes decides when approval is needed;
  Circe safely presents and answers requests that Hermes sends.
- No MCP server configuration UI. The coordinator helps with that in conversation.
- No automatic permanent command allowlisting.

These are boundaries, not unfinished promises. Promote one into the roadmap only
after user feedback demonstrates the need.

## State and ownership

- Personas and profile configuration live in the Hermes home.
- Circe-specific profile presentation lives beside the profile.
- `circe/state.json` stores only window/session restoration facts.
- `circe/memory.sqlite` stores Circe's shared personal facts, vectors, settings,
  hashed topic-key blocks for forgotten facts, task sources and handoff lineage,
  checkpoint revisions, and context receipts. Extraction and embeddings
  stay local; recalled context goes to the configured Hermes conversation model.
- `circe/last-launch.json` records the foreground profile, excluded tile
  profiles, and whether a profile was explicitly chosen as orchestrator.
- The repository's `src/` and tests are authoritative when an old document
  disagrees with current behavior.

## Release status

Automated tests, TypeScript checking, the production build, DMG creation, and a
packaged onboarding-window launch pass on the development machine.

Stable Hermes 1.1.2 (`d8778557d325`) is verified on macOS using the installed
runtime with an isolated home and synthetic loopback model. The opt-in
`test/hermes.live.test.ts` checks context search/read, model switching,
deny/allow-once approvals, and session history plus context lookup after an ACP
and gateway restart. Hosted-provider inference and native Windows runtime
compatibility are not covered by this test. See [test setup](../README.md#tests).

Before public release:

1. Exercise a real Hermes permission request through every card action.
2. Sign and notarize the macOS app and DMG.
3. Test clean onboarding and every existing-fleet adoption branch against real
   multi-profile Hermes homes.

## Next product milestone

Run a small beta. Fix failures in onboarding, permission handling, restoration,
and multi-window placement before adding new surfaces. Window arrangement is the
first likely product improvement because a larger fleet currently creates many
independent windows with no management view.

Use [BETA_TEST.md](BETA_TEST.md) for the guided session and feedback questions.
The current unsigned build is suitable only for a small trusted group.

## Working rule for coding agents

Prefer the smallest change that improves the current product. Do not implement a
dated plan task merely because it is unchecked, and do not add architecture for
a speculative later phase. Update this document when the shipped product boundary
changes.
