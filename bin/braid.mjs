#!/usr/bin/env node
import { runCli } from '../src/cli.mjs';

try {
  const code = runCli(process.argv.slice(2));
  process.exit(code || 0);
} catch (err) {
  console.error(`braid error: ${err.message}`);
  process.exit(1);
}
