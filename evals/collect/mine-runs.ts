/**
 * Mines public repos' GitHub Actions history for failure candidates.
 *
 *   export GITHUB_TOKEN=$(gh auth token)
 *   npm run collect -- --repo nodejs/node --repo vercel/next.js --pages 5
 *
 * Writes evals/out/candidates.jsonl (merged with earlier runs by id) after each repo, and
 * prints what was found and what was filtered out, and why. If one repo fails, what was
 * found so far is still saved and the run moves on to the next repo.
 */

import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { candidateId, classifyRerun, compareUrl, findFixRun, type Candidate, type RunLike } from "./classify.js";
import { makeOctokit, splitRepo, type GitHubClient } from "./github.js";
import { readJsonl, writeJsonl } from "./jsonl.js";

const DEFAULT_OUT = fileURLToPath(new URL("../out/candidates.jsonl", import.meta.url));

/** How long after a failure to look for the commit that fixed it. */
const FIX_WINDOW_DAYS = 14;
/** GitHub returns at most 1,000 results (10 pages of 100) for a run search. */
const MAX_FIX_SEARCH_PAGES = 10;

interface Stats {
  scanned: number;
  candidates: number;
  excluded: Record<string, number>;
}

const newStats = (): Stats => ({ scanned: 0, candidates: 0, excluded: {} });
const exclude = (s: Stats, reason: string) => {
  s.excluded[reason] = (s.excluded[reason] ?? 0) + 1;
};

async function failedJobs(octokit: GitHubClient, owner: string, repo: string, runId: number, attempt: number) {
  // Big matrix workflows can have more than 100 jobs, so read every page.
  const jobs = await octokit.paginate(octokit.rest.actions.listJobsForWorkflowRunAttempt, {
    owner,
    repo,
    run_id: runId,
    attempt_number: attempt,
    per_page: 100,
  });
  return jobs
    .filter((job) => job.conclusion === "failure")
    .map((job) => ({
      job_id: job.id,
      job_name: job.name,
      job_url: job.html_url ?? null,
      failed_steps: (job.steps ?? []).filter((s) => s.conclusion === "failure").map((s) => s.name),
    }));
}

/**
 * Later runs of the same workflow on the same branch name, within FIX_WINDOW_DAYS of the
 * failure. GitHub lists newest first, so every page is read: the first fix is the oldest
 * match, and stopping early would miss it. `undefined` means there were too many runs to
 * read them all, so the earliest fix can't be known.
 */
async function laterRuns(octokit: GitHubClient, owner: string, repo: string, run: RunLike) {
  const from = new Date(run.created_at);
  const to = new Date(from.getTime() + FIX_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const runs: RunLike[] = [];
  let pages = 0;
  for await (const { data } of octokit.paginate.iterator(octokit.rest.actions.listWorkflowRuns, {
    owner,
    repo,
    workflow_id: run.workflow_id,
    branch: run.head_branch ?? undefined,
    event: "pull_request",
    created: `${from.toISOString()}..${to.toISOString()}`,
    per_page: 100,
  })) {
    runs.push(...(data as RunLike[]));
    if (++pages >= MAX_FIX_SEARCH_PAGES && data.length === 100) return undefined;
  }
  return runs;
}

/**
 * Runs that passed on a rerun after failing on the same commit. Candidates are pushed onto
 * `out` as they're found, so the caller keeps them even if a later request fails.
 */
async function mineFlaky(octokit: GitHubClient, fullName: string, pages: number, max: number, stats: Stats, out: Candidate[]) {
  const { owner, repo } = splitRepo(fullName);
  for (let page = 1; page <= pages && out.length < max; page++) {
    const { data } = await octokit.rest.actions.listWorkflowRunsForRepo({
      owner,
      repo,
      status: "success",
      per_page: 100,
      page,
    });
    if (data.workflow_runs.length === 0) break;

    for (const run of data.workflow_runs) {
      stats.scanned++;
      const attempt = run.run_attempt ?? 1;
      if (attempt < 2) continue; // never rerun, so no flaky signal either way
      const previous = attempt - 1;
      const { data: prev } = await octokit.rest.actions.getWorkflowRunAttempt({
        owner,
        repo,
        run_id: run.id,
        attempt_number: previous,
      });
      const verdict = classifyRerun(run.conclusion, prev.conclusion);
      if (!verdict.candidate) {
        exclude(stats, verdict.reason);
        continue;
      }
      for (const job of await failedJobs(octokit, owner, repo, run.id, previous)) {
        out.push({
          id: candidateId(fullName, job.job_id),
          kind: "flaky_candidate",
          source_signal: "rerun_passed_same_sha",
          repo: fullName,
          workflow_name: run.name ?? null,
          run_id: run.id,
          attempt: previous,
          ...job,
          head_sha: run.head_sha,
          event: run.event,
          created_at: run.created_at,
          collected_at: new Date().toISOString(),
        });
        stats.candidates++;
      }
    }
  }
}

/** Failed PR runs where a later commit on the same PR branch passed the same workflow. */
async function mineReal(octokit: GitHubClient, fullName: string, pages: number, max: number, stats: Stats, out: Candidate[]) {
  const { owner, repo } = splitRepo(fullName);
  for (let page = 1; page <= pages && out.length < max; page++) {
    const { data } = await octokit.rest.actions.listWorkflowRunsForRepo({
      owner,
      repo,
      status: "failure",
      event: "pull_request",
      per_page: 100,
      page,
    });
    if (data.workflow_runs.length === 0) break;

    for (const run of data.workflow_runs) {
      if (out.length >= max) break;
      stats.scanned++;
      if (!run.head_branch) {
        exclude(stats, "no_head_branch");
        continue;
      }
      const later = await laterRuns(octokit, owner, repo, run as RunLike);
      if (!later) {
        exclude(stats, "fix_search_too_many_runs");
        continue;
      }
      const fix = findFixRun(run as RunLike, later);
      if (!fix) {
        exclude(stats, "no_later_passing_commit");
        continue;
      }
      const attempt = run.run_attempt ?? 1;
      for (const job of await failedJobs(octokit, owner, repo, run.id, attempt)) {
        out.push({
          id: candidateId(fullName, job.job_id),
          kind: "real_candidate",
          source_signal: "later_commit_passed",
          repo: fullName,
          workflow_name: run.name ?? null,
          run_id: run.id,
          attempt,
          ...job,
          head_sha: run.head_sha,
          event: run.event,
          created_at: run.created_at,
          fix: { run_id: fix.id, head_sha: fix.head_sha, compare_url: compareUrl(fullName, run.head_sha, fix.head_sha) },
          collected_at: new Date().toISOString(),
        });
        stats.candidates++;
      }
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      repo: { type: "string", multiple: true },
      pages: { type: "string", default: "3" },
      max: { type: "string", default: "50" },
      kinds: { type: "string", default: "flaky,real" },
      out: { type: "string", default: DEFAULT_OUT },
    },
  });
  const repos = values.repo ?? [];
  if (repos.length === 0) throw new Error("Pass at least one --repo owner/name");
  const pages = Number(values.pages);
  const max = Number(values.max);
  const kinds = new Set(values.kinds.split(","));

  const octokit = makeOctokit();
  const merged = new Map(readJsonl<Candidate>(values.out).map((c) => [c.id, c]));
  let foundThisRun = 0;
  let failures = 0;

  const miners = [
    { kind: "flaky", label: "passing runs", mine: mineFlaky },
    { kind: "real", label: "failed PR runs", mine: mineReal },
  ] as const;

  for (const repo of repos) {
    for (const { kind, label, mine } of miners) {
      if (!kinds.has(kind)) continue;
      const stats = newStats();
      const found: Candidate[] = [];
      try {
        await mine(octokit, repo, pages, max, stats, found);
      } catch (err) {
        // Keep what this repo produced before the error, and carry on with the next one.
        failures++;
        console.error(`${repo} ${kind}: stopped early: ${err instanceof Error ? err.message : String(err)}`);
      }
      console.log(`${repo} ${kind}: scanned ${stats.scanned} ${label} → ${stats.candidates} candidate jobs`, stats.excluded);
      // Save after each repo and kind, so a later failure or Ctrl-C can't lose this work.
      for (const c of found) merged.set(c.id, c);
      foundThisRun += found.length;
      writeJsonl(values.out, [...merged.values()]);
    }
  }

  console.log(`Wrote ${merged.size} candidates (${foundThisRun} from this run) to ${values.out}`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
