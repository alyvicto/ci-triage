/**
 * Pure decision logic for the collector, kept apart from the GitHub API calls so it can be
 * unit-tested. These functions only produce *candidates*: every one is checked by hand before
 * it becomes a label (see docs/PLAN.md section 6).
 */

export type Conclusion = string | null;

/** The fields of a GitHub workflow run that the collector relies on. */
export interface RunLike {
  id: number;
  workflow_id: number;
  run_attempt?: number;
  conclusion: Conclusion;
  head_sha: string;
  head_branch: string | null;
  event: string;
  created_at: string;
  head_repository?: { full_name: string } | null;
}

export type RerunVerdict = { candidate: true } | { candidate: false; reason: string };

/**
 * A run whose latest attempt passed, but whose previous attempt on the same commit failed,
 * is a flaky candidate. Anything else is excluded with a reason, so we can report how much
 * was filtered out. The common trap: attempt 1 ending `action_required` is a maintainer
 * approving a first-time contributor's run, not a failure.
 */
export function classifyRerun(latest: Conclusion, previous: Conclusion): RerunVerdict {
  if (latest !== "success") return { candidate: false, reason: `latest_${latest ?? "null"}` };
  if (previous === "failure") return { candidate: true };
  return { candidate: false, reason: `previous_${previous ?? "null"}` };
}

/**
 * For a failed PR run, finds the first later run of the same workflow, on the same branch
 * of the same repo, on a different commit, that passed. The commits between the two are
 * where the fix (and so the root cause) should be.
 */
export function findFixRun(failed: RunLike, laterRuns: readonly RunLike[]): RunLike | undefined {
  const failedRepo = failed.head_repository?.full_name;
  return laterRuns
    .filter(
      (r) =>
        r.workflow_id === failed.workflow_id &&
        r.head_branch === failed.head_branch &&
        r.head_repository?.full_name === failedRepo &&
        r.head_sha !== failed.head_sha &&
        r.created_at > failed.created_at &&
        r.conclusion === "success",
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
}

export interface Candidate {
  /** `<owner>-<repo>-<job_id>`: stable, and safe to use as a file name. */
  id: string;
  kind: "flaky_candidate" | "real_candidate";
  source_signal: "rerun_passed_same_sha" | "later_commit_passed";
  repo: string;
  workflow_name: string | null;
  run_id: number;
  /** The attempt that failed. */
  attempt: number;
  job_id: number;
  job_name: string;
  failed_steps: string[];
  head_sha: string;
  event: string;
  created_at: string;
  job_url: string | null;
  /** For real-failure candidates: the later passing run and a link to the commits between. */
  fix?: { run_id: number; head_sha: string; compare_url: string };
  collected_at: string;
}

export function candidateId(repo: string, jobId: number): string {
  return `${repo.replace("/", "-")}-${jobId}`;
}

export function compareUrl(repo: string, fromSha: string, toSha: string): string {
  return `https://github.com/${repo}/compare/${fromSha}...${toSha}`;
}
