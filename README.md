# ci-triage

AI triage for failed GitHub Actions runs: a verdict (flaky, real failure, infrastructure,
config/dependency), quoted log evidence, suspected files and a next step, posted as one PR comment.

> **Status: week 1 of the build.** The log parser, slicer, secret scrubber and dataset collector
> exist. There's no model call, Action or dashboard yet. See [docs/PLAN.md](docs/PLAN.md) for
> the full plan and milestones.

## Repo layout (so far)

```
packages/core/     log parsing, slicing and secret scrubbing (the triage agent comes in week 2)
evals/collect/     mines public repos' CI history for failure candidates, snapshots their logs
docs/              PLAN.md, decisions/ (architecture decision records)
```

## Development

Requires Node 22+ (CI uses the version in `.nvmrc`).

```bash
npm install
npm run check        # lint + typecheck + tests
npm run test:watch
```

## Building the dataset

Reading public repos' Actions data needs any GitHub token; your GitHub CLI login works:

```bash
export GITHUB_TOKEN=$(gh auth token)
npm run collect -- --repo nodejs/node --pages 5 --max 50
npm run snapshot -- --dataset-dir ../ci-triage-dataset
```

- `collect` writes candidates to `evals/out/candidates.jsonl` (git-ignored) and prints what it
  filtered out and why. For example, reruns whose first attempt was `action_required` are
  approval gates, not failures.
- `snapshot` saves each failed job's log, **scrubbed of secrets** and gzipped, into a separate
  **private** dataset repo. Raw logs never go in this repo, and GitHub deletes them after their
  retention period, so snapshot soon after collecting.

Candidates are hints, not labels: each one gets checked by hand before it enters the eval set.
