import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Writes a file so that it's either fully replaced or left untouched: the data goes to a
 * temporary file next to it, which is then renamed over the target (an atomic step on the
 * same file system). A crash or Ctrl-C mid-write can't leave a truncated file that a later
 * run would treat as complete.
 */
export function writeFileAtomic(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const rows: T[] = [];
  readFileSync(path, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (line.trim() === "") return;
      try {
        rows.push(JSON.parse(line) as T);
      } catch {
        // Name the exact spot, so a hand-edited or corrupted file is quick to fix.
        throw new Error(`${path}:${i + 1} is not valid JSON. Fix or delete that line and rerun.`);
      }
    });
  return rows;
}

export function writeJsonl(path: string, rows: readonly unknown[]): void {
  writeFileAtomic(path, rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""));
}
