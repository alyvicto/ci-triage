import { retry } from "@octokit/plugin-retry";
import { throttling } from "@octokit/plugin-throttling";
import { Octokit } from "@octokit/rest";

/** How many times one request may wait out a rate limit before the run gives up. */
const MAX_RATE_LIMIT_RETRIES = 3;

const RobustOctokit = Octokit.plugin(retry, throttling);
export type GitHubClient = InstanceType<typeof RobustOctokit>;

/**
 * Creates an Octokit client from GITHUB_TOKEN. Reading public repos' Actions data needs any
 * authenticated token; the quickest is your GitHub CLI login: `export GITHUB_TOKEN=$(gh auth token)`.
 *
 * Collection runs make thousands of requests, so the client has to survive the usual failures
 * instead of aborting halfway:
 * - `plugin-retry` retries 5xx errors and dropped connections (never 404 or 410).
 * - `plugin-throttling` waits out GitHub's hourly limit (5,000 requests) and its secondary
 *   limits (403/429 with `retry-after`), then retries the request.
 */
export function makeOctokit(): GitHubClient {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error("GITHUB_TOKEN is not set. Try: export GITHUB_TOKEN=$(gh auth token)");
  }

  const onLimit =
    (kind: string) =>
    (retryAfter: number, options: { method: string; url: string }, _octokit: unknown, retryCount: number) => {
      if (retryCount >= MAX_RATE_LIMIT_RETRIES) {
        console.warn(`${kind} hit ${retryCount + 1} times for ${options.method} ${options.url}; giving up.`);
        return false;
      }
      console.warn(`${kind} hit; waiting ${retryAfter}s, then retrying ${options.method} ${options.url}.`);
      return true;
    };

  return new RobustOctokit({
    auth: token,
    userAgent: "ci-triage-collector",
    throttle: {
      onRateLimit: onLimit("Rate limit"),
      onSecondaryRateLimit: onLimit("Secondary rate limit"),
    },
  });
}

export function splitRepo(repo: string): { owner: string; repo: string } {
  const [owner, name, ...rest] = repo.split("/");
  if (!owner || !name || rest.length > 0) throw new Error(`Expected owner/name, got "${repo}"`);
  return { owner, repo: name };
}

/** The HTTP status of an Octokit error, if it has one. */
export function statusOf(err: unknown): number | undefined {
  return typeof err === "object" && err !== null && "status" in err && typeof err.status === "number"
    ? err.status
    : undefined;
}
