import { describe, expect, it } from "vitest";
import { findAnchors, parseLog, renderSlice, sliceLog, type LogLine } from "../src/index.js";

/** Builds a log of `total` noise lines with specific lines overridden. */
function makeLog(total: number, overrides: Record<number, string>): LogLine[] {
  const rows: string[] = [];
  for (let n = 1; n <= total; n++) rows.push(overrides[n] ?? `setup output line ${n}`);
  return parseLog(rows.join("\n"));
}

describe("findAnchors", () => {
  it("recognises common failure markers and labels them", () => {
    const lines = parseLog(
      [
        "##[error]Process completed with exit code 1.",
        " FAIL  src/math.test.ts > adds numbers",
        "  2 failing",
        "Traceback (most recent call last):",
        "npm ERR! code ELIFECYCLE",
        "Error: connect ETIMEDOUT 140.82.112.3:443",
        "RuntimeError: memory access out of bounds",
        "  1) [chromium] › tests/login.spec.ts:12:5 › signs in",
        "Error: Cannot find module 'left-pad'",
        "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
      ].join("\n"),
    );

    expect(findAnchors(lines).map((a) => a.pattern)).toEqual([
      "gha_error",
      "test_failure",
      "mocha_failing",
      "python_traceback",
      "npm_error",
      "infra_error",
      "error_type",
      "playwright_failure",
      "error_type",
      "error_type",
    ]);
  });

  it("ignores lines that only mention errors in passing", () => {
    const lines = parseLog(["Found 0 errors.", "Testing error handling paths", "✓ handles errors"].join("\n"));
    expect(findAnchors(lines)).toEqual([]);
  });
});

describe("sliceLog", () => {
  it("keeps a window around each anchor plus the tail of the log", () => {
    const lines = makeLog(300, {
      200: "RuntimeError: memory access out of bounds",
      290: "##[error]Process completed with exit code 2.",
    });

    const slice = sliceLog(lines, { before: 5, after: 5, tail: 5 });

    expect(slice.windows.map(({ start, end }) => ({ start, end }))).toEqual([
      { start: 195, end: 205 },
      { start: 285, end: 300 }, // anchor window 285–295 merged with the tail 296–300
    ]);
    expect(slice.truncated).toBe(false);
    expect(slice.shownLines).toBe(27);
    expect(slice.totalLines).toBe(300);
  });

  it("merges overlapping windows so no line appears twice", () => {
    const lines = makeLog(100, { 40: "TypeError: x is undefined", 44: "##[error]boom" });
    const slice = sliceLog(lines, { before: 3, after: 3, tail: 1 });

    expect(slice.windows[0]).toMatchObject({ start: 37, end: 47 });
    expect(slice.windows[0]?.anchors.map((a) => a.n)).toEqual([40, 44]);
  });

  it("drops lower-priority windows first when over budget", () => {
    const lines = makeLog(1000, {
      100: "TypeError: noisy but generic",
      500: "TypeError: another generic one",
      800: "##[error]the real failure",
    });

    const slice = sliceLog(lines, { before: 10, after: 10, maxLines: 30, tail: 5 });

    expect(slice.truncated).toBe(true);
    const anchorLines = slice.windows.flatMap((w) => w.anchors.map((a) => a.n));
    expect(anchorLines).toEqual([800]);
    expect(slice.shownLines).toBeLessThanOrEqual(30);
  });

  it("handles an empty log", () => {
    expect(sliceLog([])).toEqual({ windows: [], totalLines: 0, shownLines: 0, truncated: false });
  });
});

describe("renderSlice", () => {
  it("prefixes line numbers and marks skipped ranges", () => {
    const lines = makeLog(20, { 10: "##[error]failed" });
    const slice = sliceLog(lines, { before: 1, after: 1, tail: 2 });

    expect(renderSlice(lines, slice)).toBe(
      [
        "… (lines 1–8 omitted)",
        "L9: setup output line 9",
        "L10: ##[error]failed",
        "L11: setup output line 11",
        "… (lines 12–18 omitted)",
        "L19: setup output line 19",
        "L20: setup output line 20",
      ].join("\n"),
    );
  });
});
