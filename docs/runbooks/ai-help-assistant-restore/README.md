# ai-help-assistant: restore copy of live version 68

**What this is.** `ai-help-assistant.v68.index.ts.txt` is the source of the live `ai-help-assistant` edge function exactly as it
was running (version 68, `verify_jwt` true) when it was temporarily replaced by a stub that answers every request with HTTP 503
(2026-11-27). It is saved as `.txt` so nothing can deploy it by accident: it is a restore copy, not a source file.

**Why it was shut off.** With only the public anon key and no login, a POST with an empty message list reached the function's own
code (HTTP 400). The function has no caller check and then reads `resident`, `billing_profile`, `payer_alias` and
`accounting_invoice` with the service-role key and calls the model, so any holder of the public key could use it.

**Provenance.**
- Read from live with `get_edge_function` on 2026-11-27 (UTC): slug `ai-help-assistant`, version 68, `verify_jwt` true,
  `ezbr_sha256` `a6c218973a8be1d6a01345d1e39f9cceeab7888ae9e86e9fc8d2d3e46749740b` (hash of the deployed bundle, not of this text).
- Saved unchanged (one minified line, 13,775 bytes, ends with a newline). Transcribed twice independently; the two copies are
  byte-identical. It was **not** hash-compared with the deployed bundle (that hash is of the bundle). A reviewer should diff it
  against the live source if the stub is ever removed that way. V8 parses it without error.
- File SHA-256: `1fbb02f79f81b800d91b32c3fee90f7370304fd46514537ffbfb0f66d07a9ced`.

**Restore (option 1: put v68 back as it was).** Deploy this text as `index.ts` with `verify_jwt` **true**. Note it is the same code
that was reachable with only the anon key; prefer option 2.

**Restore (option 2: a version with a caller check).** Deploy the reviewed replacement (the PR that adds a caller check) with
`verify_jwt` true, then confirm: an anon-key-only call returns 401 from the function, and a signed-in staff call answers.

Do not edit the `.txt`. If the stub is replaced, say so in the PR and keep this folder as the record.
