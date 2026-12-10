import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATES_DIR = path.dirname(fileURLToPath(import.meta.url));

export function readTemplate(filename) {
  return fs.readFileSync(path.join(TEMPLATES_DIR, filename), 'utf8').replace(/\r\n/g, '\n');
}

export function getTemplatePath(filename) {
  return path.join(TEMPLATES_DIR, filename);
}
