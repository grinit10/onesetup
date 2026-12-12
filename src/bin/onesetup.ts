#!/usr/bin/env node
import { KEEP_RUNNING, runCli } from '../cli.js';

try {
  const code = runCli(process.argv.slice(2));
  if (code !== KEEP_RUNNING) process.exit(code || 0);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`onesetup error: ${message}`);
  process.exit(1);
}
