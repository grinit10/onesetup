#!/usr/bin/env node
/**
 * Unified SessionStart hook injecting active cross-agent handoff context
 * across Antigravity, Claude Code, and Codex CLI/Desktop.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_HANDOFF_CHARS = 1200;
const MAX_GLOBAL_CHARS = 600;

function readStdinSync() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function findRepoRoot(startDir) {
  let cur = startDir;
  for (let i = 0; i < 12; i += 1) {
    if (
      fs.existsSync(path.join(cur, '.agents')) ||
      fs.existsSync(path.join(cur, '.git'))
    ) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return startDir;
}

function readMeaningful(filePath, maxChars) {
  if (!fs.existsSync(filePath)) return '';
  try {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return '';
    const stripped = raw
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/^#.*$/gm, '')
      .replace(/^[-*]\s*\*\*[^*]+:\*\*\s*(?:_none_|none|tbd|n\/a)?\s*$/gim, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!stripped || stripped.length < 12) return '';
    return raw.length > maxChars ? `${raw.slice(0, maxChars)}\n... [truncated]` : raw;
  } catch {
    return '';
  }
}

function main() {
  const raw = readStdinSync().trim();
  let payload = {};
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }

  const isAntigravity = Boolean(
    payload &&
      (payload.hookEventName === 'SessionStart' ||
        payload.conversationId ||
        Array.isArray(payload.workspacePaths))
  );

  const startDir =
    payload.cwd ||
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) ||
    process.cwd();

  const repoRoot = findRepoRoot(path.resolve(startDir));
  const handoffPath = path.join(repoRoot, '.agents', 'memory', 'local', 'HANDOFF.md');
  const globalActivePath = path.join(os.homedir(), '.agents', 'memory', 'active-context.md');

  const handoffText = readMeaningful(handoffPath, MAX_HANDOFF_CHARS);
  const globalText = readMeaningful(globalActivePath, MAX_GLOBAL_CHARS);

  const sections = [];
  if (handoffText) {
    sections.push(`[Workspace Handoff: ${handoffPath}]\n${handoffText}`);
  }
  if (globalText) {
    sections.push(`[Global Active Context: ${globalActivePath}]\n${globalText}`);
  }

  if (sections.length === 0) {
    if (isAntigravity) process.stdout.write('{}');
    process.exit(0);
  }

  const briefing =
    'Unified Agentic Memory Briefing (review before continuing prior work):\n\n' +
    sections.join('\n\n');

  if (isAntigravity) {
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: briefing,
            },
          },
        ],
      })
    );
  } else {
    process.stdout.write(`${briefing}\n`);
  }
  process.exit(0);
}

main();
