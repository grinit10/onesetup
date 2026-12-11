import path from 'node:path';

// eslint-disable-next-line no-control-regex
const UNSAFE = /[\\/:*?"<>|\u0000-\u001f]/;

/** True when `name` can be used as a single path segment on every supported OS. */
export function isSafeFileName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 128 &&
    !UNSAFE.test(name) &&
    !name.startsWith('.') &&
    !/[. ]$/.test(name)
  );
}

export function assertSafeFileName(name: string, what: string): void {
  if (!isSafeFileName(name)) {
    throw new Error(`Unsafe ${what} name ${JSON.stringify(name)}: it must be a plain file name without path separators.`);
  }
}

/** Hook scripts are interpolated into shell commands, so only a plain relative path is accepted. */
export function normalizeHookScript(script: string): string {
  const rel = String(script).replace(/^\.\//, '');
  if (!/^[\w@-][\w@. /-]*$/.test(rel) || rel.split('/').some((part) => part === '..' || part === '')) {
    throw new Error(`Unsafe hook script path ${JSON.stringify(script)}: use a relative path inside .agents/.`);
  }
  return rel;
}

/** Compare paths the way the usual filesystem on this OS does. */
export function foldPath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'linux' ? resolved : resolved.toLowerCase();
}

export function isInside(child: string, parent: string): boolean {
  const c = foldPath(child);
  const p = foldPath(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}
