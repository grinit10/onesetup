/**
 * @module core/redact
 *
 * Best-effort secret scanner and masker for diffs, logs, and diagnostic reports.
 *
 * Catches common ways credentials appear in config files:
 * - Multi-line PEM private key blocks (`-----BEGIN ... PRIVATE KEY-----`)
 * - Labeled `key: value` / `KEY=value` settings (like `api_key`, `password`, `token`, `secret`)
 * - Secret URL query parameters (`?token=...`, `&api_key=...`) and `user:pass@host` URLs
 * - HTTP `Bearer ...` headers
 * - Well-known provider token formats (OpenAI/Stripe `sk-...`, GitHub `ghp_...`/`github_pat_...`,
 *   GitLab `glpat-...`, Slack `xox...`, AWS `AKIA...`/`ASIA...`, Google `AIza...`/`ya29....`,
 *   npm `npm_...`, Hugging Face `hf_...`, and JWTs `eyJ...`).
 */

/** Matches `key: value` or `key=value` where the key name sounds like a credential (skips URL query keys). */
const SECRET_KEY =
  /(?<![?&\w.-])((?:["']?[\w.-]*(?:token|secret|passw(?:or)?d|db_?pass|api[_-]?key|access[_-]?key|authorization|credential|private[_-]?key|(?:set-)?cookie)[\w.-]*["']?)\s*[:=]\s*)\S.*$/gim;
/** Matches secret-like query parameters inside URLs (for example, `?token=abc` or `&api_key=xyz`). */
const SECRET_QUERY = /([?&][\w-]*(?:token|key|secret|password)[\w-]*=)[^&"'\s]+/gi;
/** Matches complete or cut-off PEM private key blocks. */
const PEM_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
/** Matches the password part of `scheme://user:password@host` URLs. */
const URL_PASSWORD = /(:\/\/[^/\s:@]*:)[^/\s@]+@/g;
/** Matches `Bearer <token>` and `Basic <base64>` HTTP authorization values. */
const AUTH_SCHEME = /\b((?:Bearer|Basic)\s+)[\w.~+/=-]{8,}/gi;
/** Matches recognizable API token formats even when there is no label next to them. */
const KNOWN_TOKEN = new RegExp(
  [
    '\\b(?:sk|pk|rk)[-_][\\w-]{16,}',
    '\\bgh[opsur]_[A-Za-z0-9]{16,}',
    '\\bgithub_pat_\\w{20,}',
    '\\bglpat-[\\w-]{16,}',
    '\\bxox[a-z]-[\\w-]{10,}',
    '\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b',
    '\\bAIza[\\w-]{30,}',
    '\\bya29\\.[\\w-]{16,}',
    '\\bnpm_\\w{20,}',
    '\\bhf_\\w{20,}',
    '\\bSG\\.[\\w-]{16,}\\.[\\w-]{16,}',
    '\\bdapi[a-f0-9]{24,}\\b',
    'https://hooks\\.slack\\.com/services/T[A-Z0-9]+/B[A-Z0-9]+/[A-Za-z0-9]+',
    'https://(?:ptb\\.|canary\\.)?discord(?:app)?\\.com/api/webhooks/\\d+/[\\w-]+',
    '\\beyJ[\\w-]{8,}\\.[\\w-]{8,}\\.[\\w-]*',
  ].join('|'),
  'g'
);

/**
 * Returns every non-empty line inside any PEM private key block in `text`.
 *
 * Line-by-line tools like {@link unifiedDiff} call this on the whole file first, because
 * looking at a single middle base64 line alone wouldn't tell you it belongs to a private key.
 *
 * @param text - Full multi-line text to scan.
 * @returns Set of individual lines that belong to a PEM private key block.
 */
export function privateKeyLines(text: string): Set<string> {
  return new Set((text.match(PEM_BLOCK) ?? []).flatMap((block) => block.split('\n')).filter((line) => line.trim()));
}

/**
 * Finds real-looking unlabeled tokens (like GitHub or AWS keys) in `text`, while ignoring
 * obvious fake examples used in docs.
 *
 * Filters out strings with fewer than 12 distinct characters, fewer than 2 digits, or words
 * like `xxxx`, `your`, `example`, or `placeholder`.
 *
 * @example
 * findKnownSecrets('token=ghp_xxxxxxxxxxxxxxxxxxxx'); // => [] (ignored as placeholder)
 *
 * @param text - Text to scan for exposed provider tokens.
 * @returns List of candidate secret tokens found.
 */
export function findKnownSecrets(text: string): string[] {
  return (text.match(KNOWN_TOKEN) ?? []).filter(
    (t) => new Set(t).size >= 12 && (t.match(/\d/g) ?? []).length >= 2 && !/x{4}|your|example|placeholder/i.test(t)
  );
}

/**
 * Masks values that look like credentials with `<redacted>` (or `<redacted private key>`).
 *
 * Acts as a safety net before diffs or logs are printed or shared; it recognizes common token
 * formats and key names, though it cannot catch every custom secret format.
 *
 * @example
 * redactSecrets('API_KEY=super-secret-123');
 * // => 'API_KEY=<redacted>'
 * redactSecrets('https://alice:hunter2@git.example.com/repo.git');
 * // => 'https://alice:<redacted>@git.example.com/repo.git'
 *
 * @param text - Text to clean before showing or saving it.
 * @returns Text with detected secrets replaced by `<redacted>` placeholders.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(PEM_BLOCK, '<redacted private key>')
    .replace(SECRET_KEY, '$1<redacted>')
    .replace(SECRET_QUERY, '$1<redacted>')
    .replace(URL_PASSWORD, '$1<redacted>@')
    .replace(AUTH_SCHEME, '$1<redacted>')
    .replace(KNOWN_TOKEN, '<redacted>');
}
