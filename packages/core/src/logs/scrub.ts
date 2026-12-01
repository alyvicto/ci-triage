/**
 * Removes secrets from log text before anything is sent to a model or stored.
 *
 * GitHub masks the secrets it knows about as `***`, but logs can still carry tokens it
 * doesn't know about (printed config, debug output, URLs with credentials). Log content is
 * untrusted, so we scrub it with patterns for common token formats plus a high-entropy check.
 *
 * Replacements never change the number of lines, so line numbers in evidence stay valid.
 */

export type SecretType =
  | "private_key"
  | "github_token"
  | "github_pat"
  | "anthropic_key"
  | "sk_key"
  | "aws_access_key_id"
  | "slack_token"
  | "npm_token"
  | "jwt"
  | "url_credentials"
  | "bearer_token"
  | "key_value"
  | "high_entropy";

export interface ScrubResult {
  text: string;
  /** How many of each kind were removed. Never contains the secrets themselves. */
  findings: Partial<Record<SecretType, number>>;
}

export const redacted = (type: SecretType) => `[REDACTED:${type}]`;

interface Rule {
  type: SecretType;
  re: RegExp;
  replace: (match: string, ...groups: string[]) => string;
}

const whole =
  (type: SecretType) =>
  (): string =>
    redacted(type);

// Order matters: specific formats first, so a GitHub token is reported as a GitHub token
// rather than as a generic `token=...` value or a high-entropy string.
const RULES: readonly Rule[] = [
  {
    type: "private_key",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    // Keep one placeholder per line so the line count doesn't change.
    replace: (m) => m.split("\n").map(() => redacted("private_key")).join("\n"),
  },
  { type: "github_pat", re: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g, replace: whole("github_pat") },
  { type: "github_token", re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g, replace: whole("github_token") },
  { type: "anthropic_key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g, replace: whole("anthropic_key") },
  { type: "sk_key", re: /\bsk-[A-Za-z0-9_-]{32,}/g, replace: whole("sk_key") },
  { type: "aws_access_key_id", re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, replace: whole("aws_access_key_id") },
  { type: "slack_token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, replace: whole("slack_token") },
  { type: "npm_token", re: /\bnpm_[A-Za-z0-9]{36}\b/g, replace: whole("npm_token") },
  {
    type: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    replace: whole("jwt"),
  },
  {
    type: "url_credentials",
    re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi,
    replace: (_m, scheme = "") => `${scheme}${redacted("url_credentials")}@`,
  },
  {
    type: "bearer_token",
    re: /\b(Bearer|token)([ \t]+)[A-Za-z0-9._~+/-]{20,}=*/gi,
    replace: (_m, word = "", space = " ") => `${word}${space}${redacted("bearer_token")}`,
  },
  {
    type: "key_value",
    // The secret-like word must end the name (DB_PASSWORD, apiKey), so names that merely
    // contain it (TokenizerError, TOKEN_COUNT) aren't touched. Separators are spaces or tabs
    // only, never a newline: an empty `INPUT_TOKEN:` must not swallow the next line. The
    // lookahead skips values an earlier rule already redacted, so nothing is counted twice.
    // The name may be quoted, as in printed JSON or YAML (`"api_key": "..."`).
    re: /\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key))(["']?)([ \t]*[:=][ \t]*)(["']?)(?!\[REDACTED:)([^\s"']{8,})\4/gi,
    replace: (_m, name = "", nameQuote = "", sep = "=", quote = "") =>
      `${name}${nameQuote}${sep}${quote}${redacted("key_value")}${quote}`,
  },
];

const ENTROPY_CANDIDATE = /[A-Za-z0-9+/_=-]{32,}/g;

/**
 * Shannon entropy in bits per character. Random base64 is close to 6; hex (commit SHAs,
 * checksums) can't exceed 4. A threshold of 4.5 skips hashes but catches random tokens.
 */
export function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / s.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

function looksLikeRandomToken(s: string): boolean {
  // Paths are long, mixed-case and high-entropy too, and they're key evidence in CI logs
  // (e.g. `node-v28.0.0-nightly2026-11-26d035ba3d4f-slim/out/Release`). So anything with a
  // slash is left alone. Trade-off: an unknown-format base64 secret containing "/" slips
  // through here; known formats and key=value pairs are still caught by the rules above.
  if (s.includes("/")) return false;
  // npm/SRI integrity hashes (`sha512-<base64>`) look random but are evidence: a mismatch is
  // how cache and lockfile failures show up.
  if (/\bsha(?:1|256|384|512)-/.test(s)) return false;
  // Require lower case, upper case and digits, so long identifiers are left alone.
  return /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s) && shannonEntropy(s) >= 4.5;
}

export function scrubSecrets(input: string): ScrubResult {
  const findings: Partial<Record<SecretType, number>> = {};
  const count = (type: SecretType) => {
    findings[type] = (findings[type] ?? 0) + 1;
  };

  let text = input;
  for (const rule of RULES) {
    text = text.replace(rule.re, (match: string, ...rest: unknown[]) => {
      count(rule.type);
      // `rest` is the capture groups followed by (offset, wholeInput); keep only the groups.
      // A group that didn't take part in the match arrives as undefined.
      const groups = rest.slice(0, -2).map((g) => (typeof g === "string" ? g : ""));
      return rule.replace(match, ...groups);
    });
  }

  text = text.replace(ENTROPY_CANDIDATE, (match) => {
    if (!looksLikeRandomToken(match)) return match;
    count("high_entropy");
    return redacted("high_entropy");
  });

  return { text, findings };
}
