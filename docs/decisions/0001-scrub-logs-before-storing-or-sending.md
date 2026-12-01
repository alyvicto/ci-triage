# 1. Scrub logs before storing or sending them, and never redact paths

Date: 2026-11-26 · Status: accepted

## Context

CI logs are untrusted input. GitHub masks the secrets it knows about as `***`, but logs can
still contain tokens it doesn't know about: printed config, debug output, URLs with credentials.
ci-triage sends log excerpts to a model and stores logs in the eval dataset.

## Decision

- Every log goes through `scrubSecrets` before it's sent to the model **or** saved to the
  dataset. The dataset never holds a secret, and the evals see exactly what the product sends.
- Rules run from most specific (known token formats: GitHub, Anthropic, AWS, Slack, npm, JWT,
  private keys) to most generic (`name=value` pairs with secret-like names, then high-entropy strings).
- Replacements never change the line count, so evidence line numbers stay valid.
- **Strings containing `/` are never treated as high-entropy secrets.** Nor are npm/SRI
  integrity hashes (`sha512-…`), whose mismatches are evidence of cache and lockfile failures.

## Why the last rule

The first real log tested (a nodejs/node build) had 9 "high-entropy" hits, and all of them
were build paths such as `node-v28.0.0-nightly2026-11-26d035ba3d4f-slim/out/Release`. File
paths are key evidence for triage, so redacting them hurts accuracy. The same log also showed a
`name: value` rule matching across a line break (an empty `INPUT_GITHUB_ACCESS_TOKEN:` swallowed
the next line's timestamp). Separators are now spaces and tabs only. Both cases are regression tests.

## Consequences

- An unknown-format base64 secret that contains `/` can slip through the entropy check. Known
  formats and secret-named `key=value` pairs are still caught.
- Scrubbing is measured: the snapshot index records redaction counts per log, and planted fake
  secrets are part of the safety evals.
