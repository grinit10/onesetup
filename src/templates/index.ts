import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Resolve the package-level `templates/` directory regardless of whether code is
 * executed from `src/`, compiled `dist/`, or `.test-build/`.
 */
function findTemplatesDir(): string {
  let cur = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(cur, 'templates');
    if (fs.existsSync(candidate) && fs.existsSync(path.join(cur, 'package.json'))) {
      return candidate;
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  throw new Error('Could not locate Onesetup templates/ directory.');
}

const TEMPLATES_DIR = findTemplatesDir();

export function readTemplate(filename: string): string {
  return fs.readFileSync(path.join(TEMPLATES_DIR, filename), 'utf8').replace(/\r\n/g, '\n');
}

export function getTemplatePath(filename: string): string {
  return path.join(TEMPLATES_DIR, filename);
}

/**
 * Versions of the session hook that Onesetup shipped. A copy that matches one was never edited, so a sync may replace
 * it with the current template.
 */
export const SHIPPED_SESSION_SCRIPTS: ReadonlySet<string> = new Set([
  'e1be0d852c62646d4fba8c70637a10fcd31f1261eb0bec18d1cd65b007d7f4ec',
  '5215903214f7a708fadb79a3b6812176a68f86786f1558fbe5ecfe5068311e58',
]);
