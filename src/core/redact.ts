const SECRET_KEY =
  /(?<![?&\w.-])((?:["']?[\w.-]*(?:token|secret|passw(?:or)?d|api[_-]?key|authorization|credential|private[_-]?key)[\w.-]*["']?)\s*[:=]\s*)\S.*$/gim;
const SECRET_QUERY = /([?&][\w-]*(?:token|key|secret|password)[\w-]*=)[^&"'\s]+/gi;
const PEM_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const URL_PASSWORD = /(:\/\/[^/\s:@]*:)[^/\s@]+@/g;
const BEARER = /\b(Bearer\s+)[\w.~+/=-]{8,}/gi;
/** Well-known credential formats, recognizable without a label. */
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
    '\\beyJ[\\w-]{8,}\\.[\\w-]{8,}\\.[\\w-]*',
  ].join('|'),
  'g'
);

/** Lines that are part of a multi-line private key, for output that is shown one line at a time. */
export function privateKeyLines(text: string): Set<string> {
  return new Set((text.match(PEM_BLOCK) ?? []).flatMap((block) => block.split('\n')).filter((line) => line.trim()));
}

/** Well-known credentials in a text, without the obvious placeholders that documentation uses. */
export function findKnownSecrets(text: string): string[] {
  return (text.match(KNOWN_TOKEN) ?? []).filter(
    (t) => new Set(t).size >= 12 && (t.match(/\d/g) ?? []).length >= 2 && !/x{4}|your|example|placeholder/i.test(t)
  );
}

/**
 * Hide values that look like credentials. This is a safety net for text people may paste or share: it
 * knows common formats and labels, and cannot recognize every secret.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(PEM_BLOCK, '<redacted private key>')
    .replace(SECRET_KEY, '$1<redacted>')
    .replace(SECRET_QUERY, '$1<redacted>')
    .replace(URL_PASSWORD, '$1<redacted>@')
    .replace(BEARER, '$1<redacted>')
    .replace(KNOWN_TOKEN, '<redacted>');
}
