/**
 * Parses a raw GitHub Actions job log into numbered lines.
 *
 * GitHub prefixes every line with an ISO timestamp (`2026-11-26T18:58:25.1219843Z `) and
 * test runners often add ANSI colour codes. Neither helps the model, and both waste tokens,
 * so we strip them. Line numbers are kept 1-based and match the raw log, so evidence quoted
 * later ("L294") can be checked against, and linked to, the original.
 */

export interface LogLine {
  /** 1-based line number in the raw log. */
  n: number;
  /** Line text with the timestamp and ANSI codes removed. */
  text: string;
}

const TIMESTAMP = /^\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;
// Covers colour/style codes (ESC [ ... m) and other CSI sequences.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export function parseLog(raw: string): LogLine[] {
  const rows = raw.split(/\r?\n/);
  // A trailing newline produces one empty final element; it isn't a real log line.
  if (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
  return rows.map((row, i) => ({
    n: i + 1,
    text: row.replace(TIMESTAMP, "").replace(ANSI, ""),
  }));
}
