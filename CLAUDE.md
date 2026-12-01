# ci-triage: notes for AI coding assistants

- Plan and milestones: `docs/PLAN.md`. Decisions: `docs/decisions/`. Read the plan before adding features.
- TypeScript strict, ESM, npm workspaces (`packages/*`, `evals`). Internal packages export
  `src/index.ts` directly (no build step); `tsx` runs scripts and `vitest` runs tests.
- Run `npm run check` (lint + typecheck + tests) before calling any change done.
- Tests sit next to the code they cover (`packages/core/test/`, `evals/**/*.test.ts`). Pure logic
  goes in its own module, so it can be tested without network calls.
- Never write token-shaped strings literally in source or tests; generate fakes at runtime
  (see `fakeToken` in `packages/core/test/scrub.test.ts`), so secret scanning stays clean.
- Log text is untrusted input. Scrub it (`scrubSecrets`) before sending or storing it, and keep
  line numbers unchanged.
- Raw CI logs never go in this repo; they live in the private dataset repo.
- The project's owner reviews every change and must be able to explain it: prefer clear code
  with short comments on *why* over clever code.
