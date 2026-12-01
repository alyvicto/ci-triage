/**
 * Picks the parts of a job log worth showing the model.
 *
 * Failed job logs can be megabytes long, and almost all of it is setup noise. We find
 * "anchor" lines that usually mark a failure (GitHub's `##[error]`, test-runner failure
 * headers, stack traces, network/OOM errors), take a window of context around each, merge
 * overlapping windows, and keep the highest-priority windows that fit a line budget.
 * The model can still ask for more through the `get_log_window` / `search_log` tools.
 */

import type { LogLine } from "./parse.js";

export interface AnchorPattern {
  name: string;
  re: RegExp;
  /** Higher wins when the budget is tight. Specific signals outrank generic ones. */
  priority: number;
}

export const ANCHOR_PATTERNS: readonly AnchorPattern[] = [
  { name: "gha_error", re: /^##\[error\]/, priority: 5 },
  { name: "test_failure", re: /^\s*(?:FAIL\s|×\s|✗\s|✕\s|●\s|not ok \d+|--- FAIL: )/, priority: 4 },
  { name: "mocha_failing", re: /^\s*\d+ failing\b/, priority: 4 },
  { name: "playwright_failure", re: /^\s*\d+\) \[[^\]]+\] › /, priority: 4 },
  { name: "python_traceback", re: /^Traceback \(most recent call last\):/, priority: 4 },
  { name: "npm_error", re: /^npm (?:ERR!|error) /, priority: 3 },
  {
    name: "infra_error",
    re: /ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|out of memory|OOMKilled|heap out of memory|received a shutdown signal|lost communication with the server|No space left on device|rate limit exceeded/i,
    priority: 3,
  },
  // `TypeError:`, plain `Error:` (Node's most common form) and Node's coded errors such as
  // `AssertionError [ERR_ASSERTION]:`.
  { name: "error_type", re: /\b(?:[A-Z][A-Za-z]*)?(?:Error|Exception)(?: \[[A-Z0-9_]+\])?:/, priority: 2 },
  { name: "exit_code", re: /Process completed with exit code [1-9]\d*/, priority: 1 },
];

export interface Anchor {
  n: number;
  pattern: string;
  priority: number;
}

export interface LogWindow {
  /** First and last line numbers in the window (inclusive, 1-based). */
  start: number;
  end: number;
  anchors: Anchor[];
}

export interface LogSlice {
  windows: LogWindow[];
  totalLines: number;
  /** Number of lines shown across all windows. */
  shownLines: number;
  /** True when some anchor windows were dropped to stay within the budget. */
  truncated: boolean;
}

export interface SliceOptions {
  /** Lines of context before each anchor. */
  before?: number;
  /** Lines of context after each anchor. */
  after?: number;
  /** Maximum lines across all windows. */
  maxLines?: number;
  /** Lines from the end of the log that are always included (final summaries live there). */
  tail?: number;
}

const DEFAULTS: Required<SliceOptions> = { before: 20, after: 10, maxLines: 400, tail: 15 };

export function findAnchors(lines: readonly LogLine[]): Anchor[] {
  const anchors: Anchor[] = [];
  for (const line of lines) {
    // First matching pattern wins, and the list is ordered from most to least specific.
    const hit = ANCHOR_PATTERNS.find((p) => p.re.test(line.text));
    if (hit) anchors.push({ n: line.n, pattern: hit.name, priority: hit.priority });
  }
  return anchors;
}

export function sliceLog(lines: readonly LogLine[], options: SliceOptions = {}): LogSlice {
  const opts = { ...DEFAULTS, ...options };
  const total = lines.length;
  if (total === 0) return { windows: [], totalLines: 0, shownLines: 0, truncated: false };

  const merged = mergeWindows(
    findAnchors(lines).map((a) => ({
      start: Math.max(1, a.n - opts.before),
      end: Math.min(total, a.n + opts.after),
      anchors: [a],
    })),
  );

  // Pick windows by their best anchor (then earliest first, since the first error is
  // usually the cause and later ones are fallout) until the budget is used up.
  const tailStart = Math.max(1, total - opts.tail + 1);
  let budget = opts.maxLines - (total - tailStart + 1);
  const ranked = [...merged].sort((a, b) => bestPriority(b) - bestPriority(a) || a.start - b.start);
  const kept: LogWindow[] = [];
  let truncated = false;
  for (const w of ranked) {
    const size = w.end - w.start + 1;
    if (size <= budget) {
      kept.push(w);
      budget -= size;
    } else {
      truncated = true;
    }
  }
  kept.push({ start: tailStart, end: total, anchors: [] });

  const windows = mergeWindows(kept);
  const shownLines = windows.reduce((sum, w) => sum + (w.end - w.start + 1), 0);
  return { windows, totalLines: total, shownLines, truncated };
}

/** Renders windows as `L<n>: text` lines, with a marker where lines were skipped. */
export function renderSlice(lines: readonly LogLine[], slice: LogSlice): string {
  const out: string[] = [];
  let previousEnd = 0;
  for (const w of slice.windows) {
    if (w.start > previousEnd + 1) out.push(`… (lines ${previousEnd + 1}–${w.start - 1} omitted)`);
    for (let n = w.start; n <= w.end; n++) {
      const line = lines[n - 1];
      if (line) out.push(`L${line.n}: ${line.text}`);
    }
    previousEnd = w.end;
  }
  if (previousEnd < slice.totalLines) out.push(`… (lines ${previousEnd + 1}–${slice.totalLines} omitted)`);
  return out.join("\n");
}

function bestPriority(w: LogWindow): number {
  return Math.max(0, ...w.anchors.map((a) => a.priority));
}

function mergeWindows(windows: readonly LogWindow[]): LogWindow[] {
  const sorted = [...windows].sort((a, b) => a.start - b.start);
  const out: LogWindow[] = [];
  for (const w of sorted) {
    const last = out[out.length - 1];
    // Merge overlapping or touching windows so no line is shown twice.
    if (last && w.start <= last.end + 1) {
      last.end = Math.max(last.end, w.end);
      last.anchors = [...last.anchors, ...w.anchors];
    } else {
      out.push({ start: w.start, end: w.end, anchors: [...w.anchors] });
    }
  }
  return out;
}
