#!/usr/bin/env node
import { runCli } from '../cli.js';

try {
  const code = runCli(process.argv.slice(2));
  process.exit(code || 0);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`onesetup error: ${message}`);
  process.exit(1);
}
