# Memory evidence acceptance

Implement the accepted next step from the memory audit: reject personal claims
that are not supported by the current user message before they can become new
facts or overwrite a previous fact's text, evidence, provenance, or timestamps.
This is Circe-owned behavior shared by Hermes and FreeHand, including opt-in
Telegram capture. Automatic capture and existing review controls remain.

## Approach

Stronger extraction instructions alone leave the observed failure unchecked.
A hosted judge would violate the local-memory workflow. Use two bounded local
passes: candidate extraction followed by a separate evidence-acceptance request
without prior fact values. Existing attribute keys may guide corrections, but
previous claims must not enter candidate generation or acceptance as evidence.
The acceptance pass checks the exact quote in its current-message context,
personal relevance, subject, attribute key, negation, and uncertainty. Only
candidates with a supported verdict can be embedded or persisted, after every
candidate has been checked. Invalid or
unavailable acceptance responses fail closed and surface through existing errors.
A second model judgment reduces risk; it is not proof of truth.

Live experiments rejected an initial accepted-ID batch format: the local model
missed negation and subject changes. Individual three-way verdict requests
(supported / contradicted / not_established) are more reliable on the synthetic
regressions. This costs up to six bounded additional local requests per capture.
Extraction and acceptance share one 60-second monotonic time budget.

Normalize known Circe context/persona frames and the exact Hermes gateway origin
header before personal extraction. Invalid known frames are skipped, not treated
as user facts. Preserve user-authored text after valid wrappers. Telegram cursors
advance for successfully processed messages with no accepted facts, but not for
model or persistence failures.

## Scope

No reclassification, deletion, or automatic rewriting of existing user memories;
no Hermes/FreeHand upgrades, new dependencies, native-memory synchronization,
new UI, or transcript-embedding work. Existing task source capture is unchanged.

## Acceptance

- Unsupported quotes and prior facts cannot cause a write in rejected cases.
- Verified explicit facts and corrections remain supported, including biography
  within a request and negated preferences.
- A failed evidence check leaves facts unchanged; Telegram retries remain safe.
- Synthetic regressions cover metadata, unrelated requests with known facts,
  malformed acceptance output, and both runtime context-frame formats.
- Standard checks, local Ollama regressions, and the installed FreeHand integration
  are run; skipped or unavailable capabilities are reported explicitly.
