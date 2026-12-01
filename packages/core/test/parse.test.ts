import { describe, expect, it } from "vitest";
import { parseLog } from "../src/index.js";

describe("parseLog", () => {
  it("strips GitHub timestamps and keeps 1-based line numbers", () => {
    const raw = [
      "2026-11-26T18:58:25.1219843Z ##[group]Run npm test",
      "2026-11-26T18:58:25.5000000Z > vitest run",
    ].join("\n");

    expect(parseLog(raw)).toEqual([
      { n: 1, text: "##[group]Run npm test" },
      { n: 2, text: "> vitest run" },
    ]);
  });

  it("removes ANSI colour codes", () => {
    const raw = "2026-11-26T18:58:25Z \u001b[31m×\u001b[39m adds numbers \u001b[2m(3 ms)\u001b[22m";
    expect(parseLog(raw)[0]?.text).toBe("× adds numbers (3 ms)");
  });

  it("handles CRLF, a byte-order mark and a trailing newline", () => {
    const raw = "﻿2026-11-26T18:58:25Z first\r\nsecond\r\n";
    expect(parseLog(raw)).toEqual([
      { n: 1, text: "first" },
      { n: 2, text: "second" },
    ]);
  });

  it("returns no lines for an empty log", () => {
    expect(parseLog("")).toEqual([]);
  });
});
