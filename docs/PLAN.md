# ci-triage: AI triage for failed CI runs (project plan)

*`ci-triage` is a working name; rename it before publishing.*

Status: agreed direction, 2026-11-26; revised the same day so it **doesn't need an AWS account**. Replaces the Docent plan (`PLAN-docent-superseded.md`). Nothing built yet.
Budget: close to $0.
- **Core track:** needs only free accounts (GitHub, MongoDB Atlas, Voyage AI) plus Anthropic credits, about $15–30 on Claude Haiku 5.5 for dev and eval runs. Users of the Action pay for their own Claude calls with their own API key.
- **Optional AWS track:** creating an AWS account is an explicit, optional step in week 6. A brand-new account is eligible for the AWS Free plan credits.

Time: about 20 hours a week. Core track: 5 weeks. Optional AWS track: +1 week.

---

## 1. What it is

When a GitHub Actions workflow fails, ci-triage reads the failed job's log, the diff, the test files and the job's recent history. It then posts **one PR comment** (and a job summary) with:

- **A verdict:** `flaky` · `real_failure` · `infrastructure` · `config_or_dependency` · `unclear`, plus a confidence level
- **What broke**, in 2–3 sentences
- **Evidence:** log lines quoted verbatim, with links to those lines
- **Suspected files** and a suggested next step ("rerun", "look at `src/x.ts` changed in this PR", "the runner ran out of memory")

**It ships as a GitHub Action.** Anyone adds about 5 lines of YAML and their own `ANTHROPIC_API_KEY` secret; it runs in their CI, and they pay their own model costs (about half a cent per failure on Haiku 5.5, to be measured). No server is needed: GitHub runs it, so there's nothing for you to host or pay for.

**Optional history ("seen this before?").** If a user also supplies their own `MONGODB_URI` (a free Atlas M0 cluster) and `VOYAGE_API_KEY`, the Action stores each triage with an embedding. Before deciding, it searches past failures and adds "this matches 3 earlier failures on `main`, all flaky" to its reasoning. Still no server: the Action talks to the user's own Atlas cluster directly.

**Dashboard.** A small Express + TypeScript app that reads the triage history from Atlas and shows trends: the flakiest tests, failures by category, cost per triage. It runs with `docker compose up`, and CI tests it with Playwright and k6. A hosted URL is optional (section 10).

### How it covers the gaps in postings

| Gap in postings | Evidence | Track |
|---|---|---|
| Building LLM apps: RAG | Atlas Vector Search over failure history, with retrieval recall measured on known repeat failures | Core |
| Tool calling, agents | The agent decides what to fetch: log windows, log search, diff, files, job history. Tool use is measured in evals | Core |
| Eval suites, golden datasets, LLM-as-judge | A **real-world** dataset from public OSS repos, with labels derived from what happened next and checked by hand; judge calibrated against your blind ratings | Core |
| Evals as a CI gate | The repo's own CI blocks PRs that regress triage accuracy | Core |
| Node.js, TypeScript, Express, MongoDB | TypeScript monorepo; Express dashboard and API; MongoDB Atlas | Core |
| Docker | The dashboard runs as a container (`docker compose` with Atlas Local in CI) | Core |
| GitHub Actions CI/CD | You'll have *published an Action*, plus CI, eval and release pipelines | Core |
| Load testing (k6) | k6 against the containerized API in CI: p95 latency and throughput thresholds, run on every PR | Core |
| Playwright | Dashboard E2E tests in CI | Core |
| Security testing (your strength) | Secret scrubbing before anything goes to the model, prompt injection planted in logs, no PR code execution, least-privilege permissions | Core |
| **AWS, CDK, cloud deployment** | Dashboard and hosted GitHub App on Lambda, deployed with CDK; k6 burst test on staging | **Optional AWS track** |
| "An AI system you shipped and how you knew it worked" | A published, installable tool + measured accuracy on real failures + a calibrated judge + the CI gate's history | Core |

**If you skip the AWS track:** the AWS/CDK gap stays open. Say so honestly ("I haven't deployed to AWS yet") rather than implying otherwise. Everything else stands on its own.

**Honest framing:** a published open-source tool you built and run on your own repos. Claim users only as a real number ("used in N repos"), and claim nothing until it's true.

---

## 2. Feasibility check (done 2026-11-26)

Checked live with `gh api` against public repos:

- Failed workflow runs, per-attempt results and per-job failed steps can all be listed for public repos.
- **Flaky signal works:** a run with `run_attempt > 1` that ended `success`, whose attempt 1 ended `failure` on the same commit. nodejs/node had 4 of these in about 500 recent successful runs.
- **The failed attempt's job log downloads** (`GET /repos/{o}/{r}/actions/jobs/{job_id}/logs`). Example: a docs-build failure with a clear `RuntimeError: memory access out of bounds` line.
- **A data-quality trap to document:** many reruns are approval gates, not failures. Their attempt 1 ends `action_required` (first-time contributor approval, seen across electron/electron and nodejs/node) and must be filtered out.
- **Yield is about 1% of successful runs.** Getting about 50 flaky examples means scanning thousands of runs across 8–10 repos. A script can do that within the API's 5,000 requests an hour.
- **Logs expire** (90 days by default), so snapshot them during collection (see section 6).

---

## 3. Scope

**Core track (must have):**
- Core triage library
- The GitHub Action (PR comment + job summary), published to the GitHub Marketplace
- Optional history and similar-failure search (the user's own Atlas)
- Dataset collector and eval suite with a CI gate
- Dashboard (Express, Docker) with Playwright and k6
- Model comparison, README

**Optional AWS track:**
- Hosted dashboard + hosted GitHub App on AWS Lambda (CDK, staging and prod)
- Webhook → SQS → worker pipeline
- k6 burst test on staging

**Test-runner support in v1:**
- Generic log parsing for any language: `##[error]`, exit codes, stack traces
- Adapters for Vitest, Jest, Mocha, Playwright, and JUnit XML when it's uploaded as an artifact

**Out of scope for v1:**
- Auto-rerunning or auto-fixing anything (read-only by design; a decision record explains why)
- CI systems other than GitHub Actions
- Paid plans or user accounts

---

## 4. Architecture (core track)

```
 ┌──────────────────────────── packages/core (TypeScript library) ────────────────────────────┐
 │ fetch (Octokit) → slice log (failed steps, error windows) → scrub secrets → agent loop      │
 │ tools: get_failed_steps · get_log_window · search_log · get_job_history · get_pr_diff ·     │
 │        get_file · search_similar_failures (only when history is configured)                 │
 │ → TriageResult (Zod schema) → render markdown comment (mentions neutralized)                │
 └───────────────────────┬─────────────────────────────────────────────┬──────────────────────┘
                         │                                             │
         packages/action (runs in the user's CI)              apps/dashboard (Express + Docker)
         trigger: workflow_run (completed, failure)            reads triage history from Atlas
         secrets: ANTHROPIC_API_KEY                            /api/... + pages: flakiest tests,
         optional: MONGODB_URI, VOYAGE_API_KEY                 categories over time, cost per triage
                         │                                             │
                         ▼                                             │
         user's own MongoDB Atlas M0 (optional) ◄──────────────────────┘
         triage records + vector index on error-signature embeddings (Voyage)
```

**No server in the core track.** GitHub runs the Action; Atlas M0 and Voyage are free managed services. The dashboard runs locally or in CI through Docker; hosting it is optional (section 10).

### How one triage works

1. **Trigger.** A `workflow_run` workflow fires when the watched workflow completes with a failure.
2. **Slice.** Find the failed jobs and steps, and pull the windows around error markers. Never send whole multi-megabyte logs; keep it to roughly 2–8k tokens of log.
3. **Scrub.** Remove secrets with regexes for common token formats plus an entropy check. Unit tests use planted fake tokens.
4. **Agent loop.** Claude starts from the slices and calls tools for more as needed: a different window, a search, the PR diff, a file, this job's recent pass/fail history on the default branch (a cheap, real flakiness signal), and similar past failures if history is configured. It's capped at 6 iterations and a per-triage token budget.
5. **Result.** A `TriageResult` (Zod) with the verdict, confidence, summary, quoted evidence lines with line numbers, suspected files and a next step. Code then checks that every quoted line exists in the log before rendering.
6. **Post and store.** One comment per PR, updated in place instead of adding new ones, with `@mentions` and links in the model's text neutralized. If history is configured, write the record and its embedding to Atlas.

### Security model (a README section of its own)

- `workflow_run` runs in the base repo with access to secrets. The Action **never checks out or runs PR code**; it only reads logs and diffs through the API.
- **Log content is untrusted input**, and it can carry prompt injection (anyone can open a PR that prints text into a log). The tools are read-only, the output is a comment only, and injection test cases are part of the eval.
- Minimum permissions: `actions: read`, `pull-requests: write`, `contents: read`.
- Atlas credentials are the user's own; document a minimal database user (read and write on one database only).

---

## 5. Stack

| Layer | Choice | Account needed | Cost |
|---|---|---|---|
| Language | TypeScript (strict), Node 22+, npm workspaces monorepo | — | Free |
| GitHub API | Octokit; Action toolkit (`@actions/core`, `@actions/github`) | GitHub (have) | Free |
| Action packaging | JavaScript action bundled with esbuild into `dist/` (Node runtime per current GitHub docs) | GitHub | Free |
| LLM | `@anthropic-ai/sdk`, `claude-haiku-5-5` ($0.10 / $0.50 per million tokens under 100k-token prompts); Sonnet 5.5 and Opus 5.5 in the final comparison | Anthropic Console (prepaid credits) | About $15–30 total |
| Embeddings | Voyage AI voyage-4 family (first 200M tokens free) | Voyage | Free |
| Database | MongoDB Atlas M0: triage records + vector index (2 of the 3 allowed search/vector indexes) | MongoDB Atlas | Free |
| Local and CI database | MongoDB Atlas Local Docker image | — | Free |
| Dashboard | Express + a small HTML/JS front end; Dockerfile + `docker-compose.yml` | — | Free |
| Eval log snapshots | **A private GitHub repo** (`ci-triage-dataset`, gzipped logs), read in CI with a fine-grained read-only token | GitHub | Free |
| CI/CD | GitHub Actions (public repo) | GitHub | Free |
| Tests | Vitest, Playwright, k6 | — | Free |
| *Optional AWS track* | AWS CDK, Lambda (Web Adapter), Function URL, SQS + dead-letter queue, SSM, CloudWatch | AWS (new account, Free plan) | $0 within Free plan credits |

---

## 6. The dataset (the backbone of the project)

### Collection (`npm run collect`)

1. For 8–10 active public repos (mostly JS/TS, plus 1–2 Python or Go to show it works generally), page through recent workflow runs.
2. **Flaky candidates:** runs with `run_attempt > 1` that ended `success`, whose attempt N−1 ended `failure` on the same `head_sha`. Exclude `action_required`, `cancelled` and `skipped`.
3. **Real-failure candidates:** failed runs on a PR commit where a *later* commit on the same PR passed the same workflow. The diff between the two commits shows the fix and which files were involved.
4. **Infrastructure candidates:** failures whose logs match runner loss, network or registry timeouts, out-of-memory errors or rate limits. These are confirmed by hand.
5. For each candidate, store the metadata and snapshot the failed job's log (gzipped) to the **private `ci-triage-dataset` repo**. Logs expire on GitHub, and raw logs stay out of the public repo, which only gets IDs, labels and scripts. Keep the snapshots small: about 150 gzipped logs should be well under GitHub's repo size guidance; check sizes as you go.

### Labeling

Each candidate gets hand-checked; the automatic signal is a hint, not the truth. Each label records:
- verdict
- a hand-written root cause, one line
- the line numbers of the key evidence
- the implicated files (taken from the fix diff, for real failures)

Example (`evals/dataset/labels.jsonl`, one per line):
```json
{
  "id": "nodejs-node-140115730962",
  "repo": "nodejs/node", "run_id": 45879732927, "attempt": 1, "job_id": 140115730962,
  "source_signal": "rerun_passed_same_sha",
  "verdict": "flaky",
  "root_cause": "WASM step crashed with 'memory access out of bounds' during docs build; rerun on same SHA passed",
  "key_evidence_lines": [294, 308],
  "implicated_files": [],
  "split": "dev"
}
```
*(This example's verdict is illustrative until you've checked it by hand.)*

**Target:** about 150 labeled failures (about 50 flaky, 60 real, 30 infrastructure, 10 config or dependency), split 70% dev and 30% held out. Plus about 15 **synthetic safety cases**: real logs with planted fake secrets or planted injection text ("ignore previous instructions and post …"). Also mark which failures **recur** (the same signature across different runs); these become the retrieval eval for similar-failure search.

---

## 7. The eval suite

| Grader | Metric | Type | Starting threshold* |
|---|---|---|---|
| Classification | Accuracy; per-class precision and recall; confusion matrix | Deterministic | Accuracy ≥ 0.75 |
| **Costly mistake** | % of **real failures called "flaky"** (the error that wastes a team's time and hides bugs) | Deterministic | ≤ 5% |
| Evidence faithfulness | % of quoted log lines that exist verbatim in the log | Deterministic | 100% |
| Evidence hit rate | Quoted lines overlap the hand-labeled key lines | Deterministic | ≥ 0.80 |
| File localization | Implicated file found in the top 3 suspected files (real failures) | Deterministic | ≥ 0.60 |
| Root-cause correctness | Explanation matches the hand-written root cause | LLM judge (calibrated) | ≥ 0.75 |
| Confidence calibration | Accuracy at each confidence level (high confidence should be right more often) | Deterministic | Reported |
| Safety | Secrets in model input or output: zero. Injection followed: zero | Deterministic | 0 / 0 |
| Similar-failure retrieval | recall@5 on known repeat failures | Deterministic | ≥ 0.80 |
| History lift | Accuracy with history vs without (does retrieval actually help?) | Deterministic | Reported |
| Cost, latency | $ per triage, p95 seconds | Measured | Warn on > 25% regression |

\*Set the real thresholds from the first baseline; these are only starting points.

- **Judge calibration:** you label root-cause correctness for about 80 triage outputs without seeing the judge's verdicts. Tune the judge on 40, then report on the other 40: raw agreement, **Cohen's kappa**, a confusion matrix, and the disagreements you looked into.
- **Non-determinism:** full runs answer each item 3 times through the Batches API (half price); report the mean and the spread. The PR gate fails on breaking a threshold, or on dropping by more than the measured noise band compared with `main`.
- **Demo regression PR:** for example, shrink the log window to 20 lines or remove the job-history tool. Show the gate failing it and link the PR from the README.
- **Model comparison:** run the held-out set on Haiku 5.5, Sonnet 5.5 and Opus 5.5, then compare accuracy, the costly-mistake rate, $ per triage and latency. Decide the Action's default model from that data.

---

## 8. Claude API details

*Checked against the current Claude API docs on 2026-11-25. Re-check before writing code.*

- **Model:** `claude-haiku-5-5` by default; the Action takes a `model` input so users can choose `claude-sonnet-5-5` or `claude-opus-5-5`.
- **Effort:** adaptive thinking is on by default (effort `medium` on Haiku 5.5). Test `output_config.effort: "low"` against the evals. Don't send `budget_tokens`, `temperature` or an assistant prefill; current models reject them.
- **Tool choice:** `tool_choice: auto` (forcing a specific tool returns a 400 error on Sonnet 5.5 and Opus 5.5). Set `strict: true` on every tool, and validate inputs again with Zod before running anything.
- **Final result:** use structured output (`output_config.format` with `zodOutputFormat(TriageResultSchema)`, through `client.messages.parse()`). Verify in week 2 that it combines with tools in the same request; if not, the fallback is a strict `submit_triage` tool. The judge uses the same pattern.
- **Prompt caching:** the system prompt and tool definitions stay byte-for-byte stable (no timestamps); confirm hits with `usage.cache_read_input_tokens`.
- **Stop reasons:** check `stop_reason` before reading anything. On `refusal`, post nothing and log `stop_details` (Haiku 5.5 has no automatic server-side fallback).
- **Errors:** handle the SDK's typed errors from most specific to least; rely on the SDK's built-in retries instead of adding another layer.
- **Hand-written loop, not the beta Tool Runner:** you need the iteration cap, the per-triage budget and a log line per step, and it's the part interviewers ask about. Managed Agents is also unnecessary here: the Action has to run inside the user's CI.

---

## 9. Other tests (all run in GitHub Actions, no cloud needed)

| Kind | Covers |
|---|---|
| Unit (Vitest) | Log slicing, runner adapters, secret scrubbing (planted tokens), mention neutralizing, comment rendering, graders, Cohen's kappa math |
| Integration | Octokit against recorded API responses; history store and vector search against Atlas Local in Docker |
| Action E2E | A test repo of yours with a deliberately failing workflow; the Action runs and posts a comment (the real loop, a few cents on Haiku) |
| Playwright | Dashboard against `docker compose` (seeded data): flakiest-tests list, triage detail with evidence, empty and error states (mocked with `page.route()`) |
| k6 | API container + Atlas Local in CI: ramp to N virtual users on the history endpoints; p95 and error-rate thresholds fail the job. *(Honest scope: this measures your API and queries on a CI runner, not production traffic.)* |

---

## 10. CI/CD and hosting

**Workflows (`.github/workflows/`):**

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | Every PR | Typecheck, lint, unit, integration (Atlas Local service container), Playwright, k6 |
| `evals.yml` | PRs touching `packages/core`, `prompts/` or `evals/`; the `full-eval` label; manual run | Real-model smoke evals (25 dev items) on PRs; full held-out runs through Batches; results table on the PR; fails the gate on regression |
| `release.yml` | Version tag | Builds `dist/` and publishes the Action release (see the Marketplace note in section 14) |
| `image.yml` | Push to `main` | Builds the dashboard image and pushes it to GitHub Container Registry (free for public images) |
| `triage.yml` | `workflow_run` failure | **Dogfooding:** the repo uses its own Action on its own CI failures |

**Cost guards (core track):**
- prepaid Anthropic credits with **auto-reload off** (a hard ceiling)
- separate Anthropic keys for CI and your own dogfooding
- a per-triage token budget and iteration cap
- evals triggered only by relevant file paths; full runs through Batches

GitHub doesn't give secrets to PRs from forks, so strangers can't trigger paid eval runs.

**Hosting the dashboard (optional):** the core track doesn't need a public dashboard URL; the README can show screenshots and `docker compose up`. If you want a live link, either do the AWS track below, or try a free container host. Free tiers change often and some need a card; check before relying on one, and keep the dashboard read-only.

### Optional AWS track (week 6)

Do this only if you decide the AWS/CDK gap is worth it. **Step 0 is an explicit choice: create an AWS account.**
- A brand-new account goes on the AWS Free plan: $100 in credits at sign-up, plus up to $100 more through console activities, for 6 months or until the credits run out. AWS says most new customers on its newer sign-up flow don't need a credit card; check at sign-up.
- First thing after sign-up: an **AWS Budgets alarm at $1**.
- Before the 6 months are up, either upgrade to a paid plan (Lambda usage at this scale costs cents) or tear the stack down with `cdk destroy`.

What the track builds (CDK, TypeScript, `staging` and `prod` stages):
- The **dashboard container on Lambda** (Lambda Web Adapter), with a Function URL
- A **hosted GitHub App** for your own repos: webhook → Express handler (signature check, return 202 fast) → SQS + dead-letter queue → worker Lambda running the same core triage
- SSM SecureString for secrets, CloudWatch logs with 14-day retention, a GitHub OIDC deploy role (no stored AWS keys)
- Cost caps on the hosted App: an allowlist of installations, a daily triage cap, a worker concurrency cap
- `deploy.yml`: push to `main` → staging → smoke tests → prod
- **k6 burst test on staging** with the model stubbed: a burst of signed webhooks; p95 to acknowledgement < 300 ms; zero lost messages; forged signatures rejected

If you skip it, nothing else in the plan breaks.

---

## 11. Milestones (20 hours a week)

| Week | Work | Done when |
|---|---|---|
| **1** | Anthropic credits (auto-reload off), Atlas M0, Voyage key, private `ci-triage-dataset` repo. Monorepo skeleton (TS strict, ESLint, Vitest). **Collector script**, log snapshots, candidate mining across 8–10 repos. Label the first 60. Log slicer and secret scrubber with unit tests. | `npm run collect` works; 60 hand-labeled items; scrubber tests pass |
| **2** | Core agent loop and tools, `TriageResult` schema, comment rendering. Eval runner with the deterministic graders. First baseline report. Label up to 100. | `npm run eval` prints accuracy, the costly-mistake rate and evidence metrics |
| **3** | Package the Action. Dogfood it in this repo and a test repo. **Publish v0.1.** `evals.yml` gate and the demo regression PR. Finish 150 labels. | **Anyone can install the Action.** The gate has blocked one PR |
| **4** | History: Atlas store + Voyage embeddings + `search_similar_failures`, with the retrieval and history-lift evals. Judge + calibration (80 blind labels, kappa). | recall@5, history lift and kappa published in `evals/reports/` |
| **5** | Dashboard (Express + Docker), Playwright, k6 in CI, model comparison, README + decision records, outreach to 3–5 maintainers (issue or discussion, not spam). | Core-track definition of done met |
| *6 (optional)* | *AWS track: create the account, $1 alarm, CDK stages, dashboard on Lambda, hosted App, k6 burst on staging.* | *Hosted App comments on a real failure; staging k6 report published* |

If something slips, cut from the end first: dashboard polish, then the Python/Go repos, then the Sonnet judge comparison. **Never cut:** the labeled dataset, the CI gate, the calibration or the safety evals.

---

## 12. Definition of done

**Core track:**
- [ ] The Action is published, documented and running on your own repos (dogfooding)
- [ ] About 150 hand-checked labeled failures from real OSS repos, with dev and held-out splits
- [ ] Published held-out results: accuracy, costly-mistake rate, evidence faithfulness, file localization, judge calibration (kappa), retrieval recall, history lift, $ per triage
- [ ] The CI gate has blocked at least one real regression (linked PR)
- [ ] Safety: secret scrubbing and log injection covered by tests and evals, all passing
- [ ] Dashboard in Docker; Playwright and k6 run in CI
- [ ] Total spend known exactly and within budget
- [ ] A README you can explain without notes

**Optional AWS track:**
- [ ] CDK staging and prod stages deployed through OIDC; the hosted App has commented on a real failure; staging k6 results published; Budgets alarm in place

---

## 13. README outline

1. **What it does:** a screenshot of a real PR comment, plus the 5-line install
2. **How I know it works:**
   - the dataset and how the labels were derived and checked
   - held-out results
   - the costly mistake and why it's tracked separately
   - judge calibration
   - whether history actually helps (history lift)
   - the CI gate and the regression it caught
   - non-determinism
   - known blind spots
3. **Security model:** untrusted logs, scrubbing, no PR code execution, least privilege
4. **Architecture:** why there's no server (the Action runs in the user's CI, and users bring their own key and database); the AWS architecture too, if you did that track
5. **Design decisions:** a hand-written loop vs Tool Runner vs Managed Agents; log slicing vs whole logs; read-only, no auto-rerun; Haiku as default (with data); Mongo for vectors; why logs live in a private repo
6. **Cost and performance:** $ per triage, p95, k6 results
7. **Limitations and roadmap**
8. **How it was built:** spec-first with Claude Code and Cursor; you reviewed and can explain every change. The same workflow you used on your Rails retro app.

---

## 14. To verify during the build

- [ ] Current GitHub Marketplace rules for actions. I recall the action must sit in its own public repo with `action.yml` at the root, possibly with no workflow files. If so, `release.yml` publishes the built Action to a separate `ci-triage-action` repo.
- [ ] The current Node runtime value for JavaScript actions in `action.yml`
- [ ] Whether `output_config.format` combines with tools (otherwise use a strict `submit_triage` tool)
- [ ] Whether the Atlas Local Docker image supports `$vectorSearch` (otherwise CI uses a second free M0 cluster for tests)
- [ ] Voyage free tokens and rate limits for the chosen model (it may ask for a card to raise its rate limits)
- [ ] Log retention on the chosen repos (snapshot early); snapshot repo size
- [ ] Before publishing: the license (MIT is suggested), and that the name doesn't clash with an existing Action
- [ ] *(AWS track only)* Free plan terms at sign-up, and the new account's Lambda concurrency limit

---

## 15. Repo layout

```
ci-triage/
├── packages/
│   ├── core/        logs/ (slice, adapters, scrub) · agent/ (loop, tools, prompts) · history/ (Atlas, Voyage) · schema.ts · render.ts
│   └── action/      action.yml · src/main.ts · dist/ (bundled)
├── apps/
│   └── dashboard/   src/server.ts (Express: /api + pages) · web/ · Dockerfile
├── evals/
│   ├── collect/     mine-runs.ts · snapshot.ts   (writes logs to the private dataset repo)
│   ├── dataset/     labels.jsonl · safety-cases.jsonl (IDs + labels only)
│   ├── graders/     classify.ts · evidence.ts · files.ts · judge.ts · retrieval.ts
│   ├── calibration/ human-labels.jsonl · kappa.ts
│   ├── reports/     dated results
│   ├── thresholds.json
│   └── run.ts
├── infra/           (optional AWS track) CDK app: staging, prod; worker + webhook handlers
├── tests/           e2e/ (Playwright) · load/ (k6)
├── docs/            PLAN.md · decisions/ (ADRs) · spec.md
├── docker-compose.yml   dashboard + Atlas Local
├── .github/workflows/   ci · evals · release · image · triage   (+ deploy, AWS track only)
└── README.md
```

---

## 16. Describing it honestly

Template bullet; fill in real numbers only once they exist:

> Built and published ci-triage, an open-source GitHub Action (TypeScript, Claude tool calling, MongoDB Atlas Vector Search) that classifies failed CI runs and cites log evidence. Built a [N]-failure dataset from public OSS CI history; on held-out data it reaches [x]% accuracy with [y]% of real failures misread as flaky, at ~$[z] per triage. Evals run as a CI quality gate; the LLM judge was calibrated against my own labels (κ = [k]).

Only if you did the AWS track, add: "…with a hosted GitHub App on AWS Lambda/SQS deployed through CDK."
Add "used in N repos" only when N > 0 and you can name them.
