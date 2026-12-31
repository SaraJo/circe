<h1 align="center">
  <img src="docs/images/circe-header.png" alt="Circe — a pixel-art crew in desktop conversation windows" width="800" />
</h1>

<p align="center"><strong>Your agent crew, at home on your desktop.</strong></p>

<p align="center">
  <a href="https://github.com/SaraJo/circe/releases"><img src="docs/images/download-macos.svg" alt="Download for macOS — Apple Silicon beta" width="280" height="80" /></a>
  <a href="https://github.com/SaraJo/circe/releases/tag/v0.2.12"><img src="docs/images/download-windows.svg" alt="Download for Windows — x64 experimental beta" width="280" height="80" /></a>
</p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="INSTALL.md">Install guide</a> ·
  <a href="#running-from-source">Run from source</a> ·
  <a href="CHANGELOG.md">Release notes</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="https://sarajo.github.io/circe/">Documentation site</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center"><sub>Requires Hermes and a connected model provider. Builds are unsigned.</sub></p>

Circe brings your [Hermes](https://hermes-agent.nousresearch.com) AI agents onto
your desktop as individual chat windows that live alongside the apps you already
use. Give your crew familiar names, pixel-art portraits, and their own colors.
Keep their work in view while you get on with yours.

![Circe agent conversations beside a document, showing a packing request and the completed list.](docs/media/circe-demo.gif)

*Planning a trip with your Circe crew. Edited for length.*
[Watch the video](docs/media/circe-demo.mp4)

## A crew you recognize

Choose a favorite fandom, universe, or community to give your agents their
identities. Bring your existing Hermes agents or start with a coordinator to
help organize your crew. You choose which agents get tiles and which identities
to keep or change.

| | What you can do |
| --- | --- |
| **Keep separate tasks in view** | Put one agent on trip planning, another on research, and another on everyday logistics. Keep their tiles beside your notes, browser, or editor. |
| **Make room for ongoing work** | Use separate conversation tabs, switch tabs while an agent is thinking, and start a fresh conversation with a handoff when a chat gets too long. |
| **Respond where work happens** | Review tool approval requests in the agent's tile. Allow an action once, allow it for the session, or choose **YOLO this task** to approve subsequent actions until the task finishes or you send a new message. |
| **Share what you're looking at** | Attach multiple local files and images in one message; images require a model with image support. |

## Your desktop, with company

Keep your agents beside the apps you already use. Each tile gives a conversation
its own space, with a familiar face, task tabs, and tool approvals within reach.

![Circe agent tiles arranged around an Apple Notes packing checklist, with a tool approval request visible in Scully's tile.](docs/images/circe-desktop.png)

<img src="docs/images/circe-tile-closeup.png" alt="Scully and Mulder's Circe tiles side by side, discussing packing and home logistics, with pixel-art avatars, conversation tabs, context meters, and image attachment buttons." width="800" />

Each tile keeps an agent's conversations, context meter, and message composer
within reach. In current source builds, use the **＋** beside the message field to
select multiple files, or drag and drop them into a tile. You can mix local files
and images, add more before sending, and remove individual attachments from the
preview. Images have a 5 MB limit each; other files stay on disk and the agent
receives their local paths to read. Multiple attachments are not included in the
0.2.12 installers. The **+** in the tab strip starts a new conversation.

## Personal memory

Current source builds automatically remember durable personal facts across agent
conversations using a local SQLite vector store and local Ollama models. Open
**Memory** in any tile to review sources, search, edit, or forget facts, or turn
automatic memory off. This feature is not included in the 0.2.12 installers.

Source builds also keep structured task checkpoints: goals, constraints,
decisions and reasons, reported progress, open questions, and next steps, each
linked to original messages. Handoffs retain that task history; blank tabs start
separate tasks. Expand **Context used** beside a response to inspect what Circe
supplied, or open **Memory → Task history & context used** to search original
messages and review checkpoints. Agents receive read-only source lookup tools
through Hermes when supported. Task history can be disabled independently.

To enable local extraction and semantic search, install and start
[Ollama](https://ollama.com), then download both models:

```sh
ollama pull qwen3:4b
ollama pull embeddinggemma
```

Click **Memory → Check local models**. A successful check confirms both models
work without saving its sample fact. Normal chat works without Ollama. Facts,
extraction, and search stay local; relevant facts are included in prompts to your
configured Hermes model, which may be hosted. Forgetting a fact does not remove
earlier conversations or Hermes's separate memory. See the
[personal memory guide](docs/USER_MEMORY.md) for details.

## Powered by Hermes

Hermes supplies the default models, tools, and integrations; Circe gives that
crew a visible home on your desktop. Hermes manages its own installation,
provider authentication, profiles, and conversations through the `hermes`
binary. Individual tiles can also use FreeHand for conversations, as described
below.

### Experimental harness choice

Available in current source builds only; not included in the published 0.2.12
installers. See [Running from source](#running-from-source) to try it.

Each agent tile can run conversations through **Hermes** or
[FreeHand](https://github.com/microsoft/FreeHand). Click the harness name beneath
the agent's model to choose. Different tiles can use different harnesses at the
same time. Switching is available when the agent is idle; each harness retains
its own conversation tabs, so switching back restores that harness's work.

Hermes remains required for onboarding, agent profiles, avatar generation, and
Telegram integration. FreeHand uses the agent's existing persona and Circe's
personal memory and history tools. It receives the persona on the first prompt
after creating or loading a conversation; Hermes conversation history and
Hermes-specific memory are not imported. FreeHand uses its own model settings
and credentials. Switching models in Circe requires the
[FreeHand ACP model-selection patch](docs/FREEHAND_MODEL_SWITCHING.md); published
FreeHand 0.1.5 does not expose model choices over ACP. With the patch, the tile's
model picker changes the active conversation's model within its configured
connection, preserving history. Choosing another provider connection is not
supported by the patch.

To try FreeHand on macOS or Linux, install it following its project instructions
and run `freehand login` in a terminal. Circe looks for `~/.local/bin/freehand`;
set `CIRCE_FREEHAND_BIN=/absolute/path/to/freehand` before launching Circe for
another location. `FREEHAND_HOME`, when set, selects FreeHand's configuration and
credentials. Native Windows tiles currently support Hermes only.

**FreeHand executes commands without tool approval prompts or a sandbox.** The
tile displays **FreeHand · no approvals** while it is selected. Circe's Hermes
approval cards do not protect FreeHand commands.

Onboarding can update selected agents' names and personas and install Circe's
orchestrator resources. You choose which identities to accept. See
[onboarding and agent behavior](docs/ONBOARDING.md) for exactly what changes,
how portraits are created, and how to revisit your choices.

## Download

**[Get the Circe beta from GitHub Releases](https://github.com/SaraJo/circe/releases)**

| Platform | Installer |
| --- | --- |
| macOS on Apple Silicon | `Circe-<version>-arm64.dmg` |
| Windows 10/11 x64 (experimental) | `Circe-<version>-windows-x64-setup.exe` |

Both installers are available in [0.2.12 beta](https://github.com/SaraJo/circe/releases/tag/v0.2.12).
See the [release notes](CHANGELOG.md) for changes and platform availability.

Install Hermes and connect a model provider before opening Circe. The beta is
unsigned; macOS builds are also unnotarized. Follow the
[install guide](INSTALL.md) for platform setup and first launch.

## Running from source

Prerequisites:

- macOS on Apple Silicon, or the experimental Windows 10/11 x64 build
  (see [Windows beta setup](docs/WINDOWS.md))
- Node.js 20 or newer and npm
- Hermes installed and a model provider configured

Fully quit any running Circe instance before starting a source build (on macOS,
use **Circe → Quit Circe** or **Cmd-Q**). Circe allows only one running instance;
a second launch can activate the existing app instead of starting your source
build.

Clone the repository, install the locked dependencies, and start Electron:

```bash
git clone https://github.com/SaraJo/circe.git
cd circe
npm ci
npm run dev
```

## Development configuration

On macOS, Circe defaults to `~/.local/bin/hermes` and `~/.hermes`.
For Windows defaults and overrides, see [Windows paths](docs/WINDOWS.md#paths).
On macOS, override either location when needed. Circe uses this executable path
directly; it does not search `PATH` for Hermes:

```bash
CIRCE_HERMES_BIN=/path/to/hermes HERMES_HOME=/path/to/hermes-home npm run dev
```

Running against the default Hermes home can change profiles when onboarding is
accepted. To exercise onboarding with a separate Hermes home on macOS, create a
temporary one and configure its model provider before starting Circe. The empty
home does not inherit configuration from your regular Hermes home. This example
uses `CIRCE_HERMES_BIN` when set, or the default installed executable, for both
provider setup and Circe:

```bash
CIRCE_TEST_HERMES_BIN="${CIRCE_HERMES_BIN:-$HOME/.local/bin/hermes}"
CIRCE_TEST_HOME="$(mktemp -d)/hermes"
mkdir -p "$CIRCE_TEST_HOME"
HERMES_HOME="$CIRCE_TEST_HOME" "$CIRCE_TEST_HERMES_BIN" setup
CIRCE_HERMES_BIN="$CIRCE_TEST_HERMES_BIN" HERMES_HOME="$CIRCE_TEST_HOME" npm run dev
```

Complete the provider setup before launching the app. If you change
`CIRCE_HERMES_BIN`, `HERMES_HOME`, `CIRCE_FREEHAND_BIN`, or `FREEHAND_HOME`, fully
quit Circe and relaunch it from the terminal with the new values. An existing
instance keeps its original environment.

Stop the development app with Control-C in the terminal that launched it.

## Tests

```bash
npm test
npm run typecheck
```

The default tests use isolated fixtures. `test/fake/hermes.ts` implements the
same `HermesRuntime` interface the app uses, backed by three scenarios - a machine
with no Hermes, a fresh Hermes install, and an install that already has seven
configured agents. That is how the off-machine cases are covered.

To check an installed Hermes runtime explicitly:

```bash
CIRCE_TEST_HERMES_BIN=/absolute/path/to/hermes npm test -- test/hermes.live.test.ts
```

Verified on macOS with stable Hermes **1.1.2** (`d8778557d325`). This opt-in test
uses the installed runtime and clones its managed dependencies into a temporary
home. It uses synthetic data and a loopback model endpoint, without copying
provider credentials or personal conversations. It checks context search/read,
model switching, deny/allow-once approvals, and history plus context lookup after
an ACP and gateway restart. It does not test a hosted provider's responses.
For a nonstandard installation home, also set `CIRCE_TEST_HERMES_HOME`.

## Building installers

For the Windows beta, run `npm run dist:win`. See [Windows setup and testing](docs/WINDOWS.md).

```bash
npm run dist
```

The application icon is generated from `resources/icon-v4.png`, whose warm,
flat visual style matches the onboarding experience. Earlier concepts remain at
`resources/icon-v2.png`, `resources/icon-v3.png`, and `resources/icon.png` for
comparison.

## Verification status

The automated suite, typecheck, production build, DMG creation, and packaged
onboarding-window launch have been verified. A complete onboarding run on a
clean Mac and all Hermes permission-card actions remain release checks.
An isolated Hermes 1.1.2 tile walkthrough covers streaming, model switching,
and deny/allow-once approval cards; it uses a synthetic model endpoint.
