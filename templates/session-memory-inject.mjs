#!/usr/bin/env node
/**
 * Unified SessionStart hook injecting active cross-agent handoff context
 * across Antigravity, Claude Code, Codex CLI/Desktop, and Cursor.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_HANDOFF_CHARS = 5000;
const MAX_GLOBAL_CHARS = 600;
const AUTO_NOTE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CAPTURE_MARK = /\n<!-- onesetup:capture (\{.*\}) -->\s*$/;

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

/** Bring an automatic note up to date first, in case the last session was cut off. Does nothing unless that is turned on. */
function refreshHandoff(raw) {
  const script = path.join(os.homedir(), '.agents', 'hooks', 'auto-capture.mjs');
  if (!fs.existsSync(script)) return;
  spawnSync(process.execPath, [script, '--before-session'], { input: raw, stdio: ['pipe', 'ignore', 'ignore'], timeout: 7000, windowsHide: true });
}

/**
 * Automatic notes are there for a change of agent. The agent that did the work does not need its own note back,
 * and an old one is more likely to distract than to help. Notes that were captured or edited on purpose always count.
 */
function isUsefulTo(note, payload) {
  const text = note.replace(/\r\n/g, '\n');
  const match = CAPTURE_MARK.exec(text);
  if (!match) return true;
  try {
    const mark = JSON.parse(match[1]);
    const sha = crypto.createHash('sha256').update(text.slice(0, match.index).trimEnd()).digest('hex');
    if (mark.auto !== true || mark.sha !== sha) return true;
    const transcript = typeof payload.transcript_path === 'string' ? path.basename(payload.transcript_path) : '';
    const client = transcript.startsWith('rollout-') ? 'codex' : transcript.endsWith('.jsonl') ? 'claude-code' : '';
    return mark.client !== client && Date.now() - Date.parse(mark.at) < AUTO_NOTE_MAX_AGE_MS;
  } catch {
    return true;
  }
}

function readMeaningful(filePath, maxChars, payload) {
  if (!fs.existsSync(filePath)) return '';
  try {
    const full = fs.readFileSync(filePath, 'utf8');
    if (!isUsefulTo(full, payload)) return '';
    const raw = full.replace(CAPTURE_MARK, '').trim();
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

  const isCursor = payload?.hook_event_name === 'sessionStart';
  const isAntigravity = !isCursor && Boolean(
    payload &&
      (payload.hookEventName === 'SessionStart' ||
        payload.conversationId ||
        Array.isArray(payload.workspacePaths))
  );

  const startDir =
    payload.cwd ||
    (Array.isArray(payload.workspace_roots) && payload.workspace_roots[0]) ||
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) ||
    process.cwd();

  refreshHandoff(raw);
  const repoRoot = findRepoRoot(path.resolve(startDir));
  const handoffPath = path.join(repoRoot, '.agents', 'memory', 'local', 'HANDOFF.md');
  const globalActivePath = path.join(os.homedir(), '.agents', 'memory', 'active-context.md');

  const handoffText = readMeaningful(handoffPath, MAX_HANDOFF_CHARS, payload);
  const globalText = readMeaningful(globalActivePath, MAX_GLOBAL_CHARS, payload);

  const sections = [];
  if (handoffText) {
    sections.push(`[Workspace Handoff: ${handoffPath}]\n${handoffText}`);
  }
  if (globalText) {
    sections.push(`[Global Active Context: ${globalActivePath}]\n${globalText}`);
  }

  if (sections.length === 0) {
    if (isAntigravity || isCursor) process.stdout.write('{}');
    process.exit(0);
  }

  const briefing =
    'Unified Agentic Memory Briefing (review before continuing prior work):\n\n' +
    sections.join('\n\n');

  if (isCursor) {
    process.stdout.write(JSON.stringify({ additional_context: briefing }));
  } else if (isAntigravity) {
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
