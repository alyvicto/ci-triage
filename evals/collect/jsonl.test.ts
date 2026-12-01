import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readJsonl, writeFileAtomic, writeJsonl } from "./jsonl.js";

describe("jsonl files", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ci-triage-jsonl-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips rows and reads a missing file as empty", () => {
    const path = join(dir, "nested", "rows.jsonl");
    expect(readJsonl(path)).toEqual([]);
    writeJsonl(path, [{ id: "a" }, { id: "b" }]);
    expect(readJsonl(path)).toEqual([{ id: "a" }, { id: "b" }]);
  });

  it("replaces files in one step and leaves no temporary file behind", () => {
    const path = join(dir, "log.gz");
    writeFileAtomic(path, "first");
    writeFileAtomic(path, "second");
    expect(readdirSync(dir)).toEqual(["log.gz"]);
  });

  it("names the file and line of a corrupted row", () => {
    const path = join(dir, "bad.jsonl");
    writeFileSync(path, '{"id":"a"}\n{"id":\n');
    expect(() => readJsonl(path)).toThrow(`${path}:2 is not valid JSON`);
  });
});
