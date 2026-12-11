// Run every compiled *.test.js under a directory. Node 20 does not expand globs and cmd.exe does not either.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2] ?? '.test-build/test';
const files = fs
  .readdirSync(root, { recursive: true })
  .map((f) => path.join(root, String(f)))
  .filter((f) => f.endsWith('.test.js') && !f.includes('node_modules'))
  .sort();
if (files.length === 0) {
  console.error(`No test files found in ${root}`);
  process.exit(1);
}
process.exit(spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1);
