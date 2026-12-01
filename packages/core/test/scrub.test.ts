import { describe, expect, it } from "vitest";
import { redacted, scrubSecrets, shannonEntropy } from "../src/index.js";

/**
 * Fake secrets are generated at test time instead of written out literally. That keeps
 * token-shaped strings out of the source, so GitHub's secret scanning doesn't flag the repo.
 * The generator is seeded, so the values are the same on every run.
 */
function fakeToken(length: number, seed = 42): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let state = seed;
  let out = "";
  for (let i = 0; i < length; i++) {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    out += chars[state % chars.length];
  }
  return out;
}

describe("scrubSecrets: known token formats", () => {
  const cases: Array<[string, string]> = [
    ["github_token", "ghp_" + fakeToken(36)],
    ["github_pat", "github_pat_" + fakeToken(22) + "_" + fakeToken(59, 7)],
    ["anthropic_key", "sk-ant-api03-" + fakeToken(40)],
    ["aws_access_key_id", "AKIA" + fakeToken(16).toUpperCase()],
    ["slack_token", "xoxb-" + fakeToken(24)],
    ["npm_token", "npm_" + fakeToken(36)],
    ["jwt", "eyJ" + fakeToken(20) + ".eyJ" + fakeToken(30, 3) + "." + fakeToken(25, 9)],
  ];

  for (const [type, secret] of cases) {
    it(`redacts a ${type}`, () => {
      const { text, findings } = scrubSecrets(`debug: using ${secret} for auth`);
      expect(text).not.toContain(secret);
      expect(text).toContain(redacted(type as never));
      expect(findings).toEqual({ [type]: 1 });
    });
  }
});

describe("scrubSecrets: context-based rules", () => {
  it("redacts credentials inside URLs but keeps the host", () => {
    const { text } = scrubSecrets("cloning https://deploy-bot:" + fakeToken(20) + "@github.com/acme/app.git");
    expect(text).toBe(`cloning https://${redacted("url_credentials")}@github.com/acme/app.git`);
  });

  it("redacts bearer tokens but keeps the word Bearer", () => {
    const { text } = scrubSecrets("Authorization: Bearer " + fakeToken(30, 5).toLowerCase());
    expect(text).toBe(`Authorization: Bearer ${redacted("bearer_token")}`);
  });

  it("redacts the value of key=value pairs with secret-like names", () => {
    const { text, findings } = scrubSecrets("DB_PASSWORD=hunter2hunter2 API_KEY: 'abcd1234efgh'");
    expect(text).toBe(`DB_PASSWORD=${redacted("key_value")} API_KEY: '${redacted("key_value")}'`);
    expect(findings).toEqual({ key_value: 2 });
  });

  it("redacts secrets under quoted names, as in printed JSON or YAML", () => {
    // Low-entropy values, so only the key_value rule (not the entropy check) can catch them.
    expect(scrubSecrets('{"db_password": "hunter2hunter2"}')).toEqual({
      text: `{"db_password": "${redacted("key_value")}"}`,
      findings: { key_value: 1 },
    });
    expect(scrubSecrets("  'api_key': 'abcdefghijkl'").text).toBe(`  'api_key': '${redacted("key_value")}'`);
  });

  it("doesn't count a token twice when it also sits in a key=value pair", () => {
    const { text, findings } = scrubSecrets("GITHUB_TOKEN=ghp_" + fakeToken(36));
    expect(text).toBe(`GITHUB_TOKEN=${redacted("github_token")}`);
    expect(findings).toEqual({ github_token: 1 });
  });

  it("never matches a key=value pair across a line break", () => {
    // Seen in a real nodejs/node log: an empty action input followed by the next timestamped line.
    const input = "  INPUT_GITHUB_ACCESS_TOKEN: \n2026-11-26T19:42:52.2609430Z   INPUT_INSTALL_OPTIONS: ";
    expect(scrubSecrets(input)).toEqual({ text: input, findings: {} });
  });

  it("redacts private key blocks without changing the line count", () => {
    const input = ["before", "-----BEGIN RSA PRIVATE KEY-----", fakeToken(64), fakeToken(64, 2), "-----END RSA PRIVATE KEY-----", "after"].join("\n");
    const { text } = scrubSecrets(input);
    const lines = text.split("\n");
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe("before");
    expect(lines[5]).toBe("after");
    expect(text).not.toContain("PRIVATE KEY");
  });

  it("catches unknown high-entropy tokens", () => {
    const secret = fakeToken(40, 11);
    const { text, findings } = scrubSecrets(`export MYSTERY=${secret.slice(0, 4)}${secret}`);
    expect(text).toContain(redacted("high_entropy"));
    expect(findings.high_entropy).toBe(1);
  });
});

describe("scrubSecrets: leaves normal log content alone", () => {
  const untouched = [
    "HEAD is now at 3f2a9c8e1b7d4a6f0e5c2b9a8d7f6e5c4b3a2f1e Merge pull request #42",
    "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    "/home/runner/work/ci-triage/ci-triage/node_modules/@typescript-eslint/Parser2/dist/index.js",
    "Run actions/checkout@v5 with token: ***",
    "✓ packages/core/test/slice.test.ts (8 tests) 12ms",
    "TokenizerError: unexpected end of input at line 3",
    "TOKEN_COUNT=123456789 tokens processed",
    // Seen in a real nodejs/node log: a build path that looks random but is evidence.
    "export BUILT_PRODUCTS_DIR=/Users/runner/work/_temp/node-v28.0.0-nightly2026-11-26d035ba3d4f-slim/out/Release",
    // npm integrity hash with no "/" in it (about 1 in 4 are like this).
    `npm ERR! sha512-${fakeToken(86, 13)}== integrity checksum failed`,
  ];

  for (const line of untouched) {
    it(`keeps: ${line.slice(0, 50)}`, () => {
      expect(scrubSecrets(line)).toEqual({ text: line, findings: {} });
    });
  }
});

it("would treat that integrity hash as random without its sha512- prefix", () => {
  // Proves the integrity-hash case above is a real test of the exception, not a weak string.
  expect(scrubSecrets(`npm ERR! ${fakeToken(86, 13)}== failed`).findings).toEqual({ high_entropy: 1 });
});

describe("shannonEntropy", () => {
  it("is 0 for a repeated character and 4 bits for 16 equally common hex digits", () => {
    expect(shannonEntropy("aaaa")).toBe(0);
    expect(shannonEntropy("0123456789abcdef")).toBe(4);
  });
});
