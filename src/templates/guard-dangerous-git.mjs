#!/usr/bin/env node
/**
 * Unified PreToolUse guardrail blocking destructive git & filesystem commands
 * across Antigravity, Claude Code, and Codex CLI/Desktop.
 */
import fs from 'node:fs';

const BLOCKED_RULES = [
  {
    id: 'git-force-push',
    regex: /\bgit\s+(?:[^\n]*?\s)?push\b[^\n]*?(?:--force(?:-with-lease|-if-includes)?|\s-f(?:\s|$))/i,
    reason: 'Force-pushing (`git push --force` / `-f`) is blocked by the unified git guardrail.',
  },
  {
    id: 'git-reset-hard',
    regex: /\bgit\s+reset\s+--hard\b/i,
    reason: '`git reset --hard` discards uncommitted work and is blocked by the unified git guardrail.',
  },
  {
    id: 'git-clean-force',
    regex: /\bgit\s+clean\b[^\n]*?\s-[a-zA-Z]*f/i,
    reason: '`git clean -f` permanently deletes untracked files and is blocked by the unified git guardrail.',
  },
  {
    id: 'git-branch-force-delete',
    regex: /\bgit\s+branch\s+(?:[^\n]*?\s)?-D\b/,
    reason: '`git branch -D` force-deletes unmerged branches and is blocked by the unified git guardrail.',
  },
  {
    id: 'git-discard-worktree',
    regex: /\bgit\s+(?:checkout(?:\s+--)?|restore)\s+\.(?:\s|$|[;&|])/,
    reason: 'Discarding all working tree changes (`git checkout .` / `git restore .`) is blocked by the unified git guardrail.',
  },
  {
    id: 'destructive-root-delete',
    regex: /(?:^|[;&|\s])rm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(?:\/(?:\s|$|\*)|~(?:\/|\s|$)|[A-Za-z]:\\(?:\s|$))/i,
    reason: 'Recursive force deletion on root/home directory is blocked by the unified safety guardrail.',
  },
];

function readStdinSync() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function main() {
  const raw = readStdinSync().trim();
  if (!raw) process.exit(0);

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.exit(0);
  }

  const isAntigravity = Boolean(
    payload && (payload.toolCall || payload.hookEventName === 'PreToolUse' || payload.conversationId)
  );

  let command = '';
  if (payload?.toolCall) {
    const toolName = String(payload.toolCall.name || '').toLowerCase();
    if (toolName && toolName !== 'run_command') {
      process.stdout.write(JSON.stringify({ decision: 'allow' }));
      process.exit(0);
    }
    const args = payload.toolCall.args || {};
    command = String(args.CommandLine || args.commandLine || args.command || args.cmd || '');
  } else if (payload?.tool_input) {
    const input = payload.tool_input;
    command = String(input.command || input.cmd || input.CommandLine || '');
  } else if (typeof payload?.command === 'string') {
    command = payload.command;
  }

  if (!command) {
    if (isAntigravity) process.stdout.write(JSON.stringify({ decision: 'allow' }));
    process.exit(0);
  }

  for (const rule of BLOCKED_RULES) {
    if (rule.regex.test(command)) {
      if (isAntigravity) {
        process.stdout.write(
          JSON.stringify({
            decision: 'deny',
            reason: `${rule.reason} Ask the user to run it manually if truly needed.`,
          })
        );
        process.exit(0);
      } else {
        process.stderr.write(
          `BLOCKED (${rule.id}): ${rule.reason} Ask the user to run it manually if truly needed.\n`
        );
        process.exit(2);
      }
    }
  }

  if (isAntigravity) process.stdout.write(JSON.stringify({ decision: 'allow' }));
  process.exit(0);
}

main();
