import { describe, expect, it } from "vitest";
import { candidateId, classifyRerun, compareUrl, findFixRun, type RunLike } from "./classify.js";

describe("classifyRerun", () => {
  it("flags a rerun that passed after a failed attempt", () => {
    expect(classifyRerun("success", "failure")).toEqual({ candidate: true });
  });

  it("excludes approval gates (attempt 1 waiting on a maintainer), not failures", () => {
    expect(classifyRerun("success", "action_required")).toEqual({
      candidate: false,
      reason: "previous_action_required",
    });
  });

  it("excludes cancelled first attempts and runs that didn't pass in the end", () => {
    expect(classifyRerun("success", "cancelled")).toMatchObject({ candidate: false, reason: "previous_cancelled" });
    expect(classifyRerun("failure", "failure")).toMatchObject({ candidate: false, reason: "latest_failure" });
    expect(classifyRerun(null, "failure")).toMatchObject({ candidate: false, reason: "latest_null" });
  });
});

describe("findFixRun", () => {
  const failed: RunLike = {
    id: 1,
    workflow_id: 10,
    conclusion: "failure",
    head_sha: "aaa",
    head_branch: "fix-login",
    event: "pull_request",
    created_at: "2026-11-20T10:00:00Z",
    head_repository: { full_name: "contributor/app" },
  };
  const later = (overrides: Partial<RunLike>): RunLike => ({
    ...failed,
    id: 2,
    conclusion: "success",
    head_sha: "bbb",
    created_at: "2026-11-20T11:00:00Z",
    ...overrides,
  });

  it("returns the earliest later passing run on a new commit", () => {
    const fix = findFixRun(failed, [
      later({ id: 3, head_sha: "ccc", created_at: "2026-11-20T12:00:00Z" }),
      later({ id: 2 }),
    ]);
    expect(fix?.id).toBe(2);
  });

  it("ignores runs on the same commit (that's a rerun, not a fix)", () => {
    expect(findFixRun(failed, [later({ head_sha: "aaa" })])).toBeUndefined();
  });

  it("ignores other workflows, branches, forks, earlier runs and runs that didn't pass", () => {
    const decoys = [
      later({ workflow_id: 99 }),
      later({ head_branch: "main" }),
      later({ head_repository: { full_name: "someone-else/app" } }),
      later({ created_at: "2026-11-20T09:00:00Z" }),
      later({ conclusion: "failure" }),
    ];
    expect(findFixRun(failed, decoys)).toBeUndefined();
  });
});

describe("ids and links", () => {
  it("makes file-safe ids and compare links", () => {
    expect(candidateId("nodejs/node", 140115730962)).toBe("nodejs-node-140115730962");
    expect(compareUrl("nodejs/node", "aaa", "bbb")).toBe("https://github.com/nodejs/node/compare/aaa...bbb");
  });
});
