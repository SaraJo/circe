# Freehand model switching in Circe

Circe's model picker uses the `models` state returned by ACP `session/new` and
`session/load`, then sends `session/set_model` for the active conversation.
Published Freehand 0.1.5 does not implement those parts of ACP.

[The Freehand patch](../patches/freehand-acp-model-switching.patch) adds them. It
uses Freehand's existing model discovery and controller configuration methods.
The selected model is saved in the conversation, with its transcript and MCP
connections intact. Busy sessions and unadvertised model IDs are rejected.
Other conversations and global defaults retain their own settings. Model
discovery failure does not prevent opening a conversation on its current model.

Selection is limited to models offered by the conversation's configured
connection. Selecting a different provider connection is not implemented.

## Installation

Clone [Freehand](https://github.com/microsoft/FreeHand) at tag `v0.1.5`, then run
from that checkout, replacing the patch path with your Circe checkout:

```sh
git apply /path/to/circe/patches/freehand-acp-model-switching.patch
uv sync --extra dev
uv run pytest -q tests/test_acp.py tests/test_web_model_picker.py
uv run pyflakes src tests .github/scripts
uv tool install --force .
```

Restart Circe to launch fresh Freehand processes and refresh model choices for
existing conversations. This installation retains the normal
`~/.local/bin/freehand` executable used by Circe. Circe does not patch external
installations automatically.

This is a local patch, not an upstream Freehand release. Upgrading Freehand from
PyPI replaces it. To return to the published release:

```sh
uv tool install --force freehand-ai==0.1.5
```

## Verification

- Freehand ACP and existing web model-picker tests: 51 passed.
- Circe ACP and harness integration tests: 60 passed; TypeScript checking passed.
- The real-runtime Circe test uses a temporary Freehand home, a fake model
  endpoint, and an HTTP MCP server. It switches an existing conversation,
  verifies the new model receives the earlier messages and can call context
  tools, then restarts the process and verifies the saved model and history.
- No real provider inference or changes to personal conversations are needed.

Run `test/freehand.live.test.ts` from your Circe checkout against the installed
patched runtime with:

```sh
CIRCE_TEST_FREEHAND_BIN="$HOME/.local/bin/freehand" npm test -- test/freehand.live.test.ts
```
