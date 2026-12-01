/**
 * Downloads the failed job's log for each candidate, scrubs secrets, and saves it gzipped
 * into the private dataset repo. GitHub deletes logs after their retention period (90 days
 * by default), so snapshot soon after collecting.
 *
 *   export GITHUB_TOKEN=$(gh auth token)
 *   npm run snapshot -- --dataset-dir ~/Documents/GitHub/ci-triage-dataset
 *
 * Logs are scrubbed before saving, so the dataset never holds a secret, and the evals see
 * exactly what the product sends to the model. Scrubbing keeps line numbers unchanged.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { parseLog, scrubSecrets } from "@ci-triage/core";
import type { Candidate } from "./classify.js";
import { makeOctokit, splitRepo, statusOf } from "./github.js";
import { readJsonl, writeFileAtomic, writeJsonl } from "./jsonl.js";

const DEFAULT_IN = fileURLToPath(new URL("../out/candidates.jsonl", import.meta.url));

interface SnapshotEntry {
  id: string;
  status: "saved" | "expired" | "not_found";
  lines?: number;
  bytes?: number;
  gz_bytes?: number;
  /** sha256 of the scrubbed log, so later edits to a snapshot are detectable. */
  sha256?: string;
  redactions?: Record<string, number>;
  fetched_at: string;
}

async function main() {
  const { values } = parseArgs({
    options: {
      in: { type: "string", default: DEFAULT_IN },
      "dataset-dir": { type: "string", default: process.env.DATASET_DIR },
      limit: { type: "string" },
    },
  });
  const datasetDir = values["dataset-dir"];
  if (!datasetDir) throw new Error("Pass --dataset-dir (your private dataset repo clone) or set DATASET_DIR");

  const logsDir = join(resolve(datasetDir), "logs");
  mkdirSync(logsDir, { recursive: true });
  const indexPath = join(logsDir, "index.jsonl");
  const index = new Map(readJsonl<SnapshotEntry>(indexPath).map((e) => [e.id, e]));

  const candidates = readJsonl<Candidate>(values.in);
  // A log counts as done only when the index says "saved" and its file exists. So a log
  // file from a run that died before indexing it is fetched again, never left half-recorded.
  // Expired logs are gone from GitHub for good, so they're not retried.
  const todo = candidates.filter((c) => {
    const status = index.get(c.id)?.status;
    if (status === "expired") return false;
    return status !== "saved" || !existsSync(join(logsDir, `${c.id}.log.gz`));
  });
  const batch = values.limit ? todo.slice(0, Number(values.limit)) : todo;
  console.log(`${candidates.length} candidates, ${todo.length} without a snapshot, fetching ${batch.length}`);

  const octokit = makeOctokit();
  let failed = 0;
  for (const c of batch) {
    const { owner, repo } = splitRepo(c.repo);
    const fetched_at = new Date().toISOString();
    try {
      const res = await octokit.rest.actions.downloadJobLogsForWorkflowRun({ owner, repo, job_id: c.job_id });
      const raw = typeof res.data === "string" ? res.data : Buffer.from(res.data as ArrayBuffer).toString("utf8");
      const { text, findings } = scrubSecrets(raw);
      const gz = gzipSync(text);
      writeFileAtomic(join(logsDir, `${c.id}.log.gz`), gz);
      index.set(c.id, {
        id: c.id,
        status: "saved",
        lines: parseLog(text).length,
        bytes: Buffer.byteLength(text),
        gz_bytes: gz.length,
        sha256: createHash("sha256").update(text).digest("hex"),
        redactions: findings,
        fetched_at,
      });
      console.log(`saved ${c.id} (${Math.round(gz.length / 1024)} KB gzipped)`);
    } catch (err) {
      const status = statusOf(err);
      if (status === 410 || status === 404) {
        index.set(c.id, { id: c.id, status: status === 410 ? "expired" : "not_found", fetched_at });
        console.warn(`skipped ${c.id}: log ${status === 410 ? "expired" : "not found"}`);
      } else if (status === 401) {
        throw err; // a bad token fails every request, so stop now
      } else {
        // The client already retried; record nothing, so the next run tries this one again.
        failed++;
        console.warn(`failed ${c.id}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
    }
    // Save after every log, so stopping the run at any point loses nothing already fetched.
    writeJsonl(indexPath, [...index.values()]);
  }

  console.log(`Index: ${indexPath}`);
  if (failed > 0) {
    console.error(`${failed} logs failed to download; rerun to retry them.`);
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
