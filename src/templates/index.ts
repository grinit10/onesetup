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
