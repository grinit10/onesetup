import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDir } from '../core/fs-utils.js';
import type { HandoffOptions, HandoffResult } from '../types.js';

const EMPTY_HANDOFF = '# Active Cross-Agent Handoff\n\n<!-- Populate when handing off in-progress work between agents. Leave template-only when idle. -->\n';

export function runHandoff({
  subcommand = 'status',
  slug = 'session',
  home = os.homedir(),
  workspace = process.cwd(),
  quiet = false,
}: HandoffOptions = {}): HandoffResult {
  const repoRoot = path.resolve(workspace);
  const localDir = path.join(repoRoot, '.agents', 'memory', 'local');
  const handoffPath = path.join(localDir, 'HANDOFF.md');
  const sessionLogPath = path.join(localDir, 'SESSION_LOG.md');
  const globalActivePath = path.join(home, '.agents', 'memory', 'active-context.md');
  const archiveDir = path.join(home, '.agents', 'memory', 'handoffs');

  if (subcommand === 'init') {
    ensureDir(localDir, false);
    let branch = 'unknown';
    let commits = '';
    let status = '';
    try {
      branch = execSync('git branch --show-current', { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      commits = execSync('git log -n 3 --oneline', { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      status = execSync('git status -sb', { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      // non-git folder
    }
    const content = [
      '# Active Cross-Agent Handoff',
      '',
      `- **Timestamp:** ${new Date().toISOString()}`,
      '- **Last Agent:** <antigravity | claude | codex | cursor>',
      `- **Branch:** ${branch}`,
      '- **Goal:** <1-2 sentence objective>',
      '',
      '## Completed',
      '- ',
      '',
      '## Remaining / Next Steps',
      '1. ',
      '',
      '## Key Files',
      '- ',
      '',
      '## Open Risks / Blockers',
      '- None',
      '',
      '<!-- Recent git context at init:',
      status,
      commits,
      '-->',
      '',
    ].join('\n');
    fs.writeFileSync(handoffPath, content, 'utf8');
    if (!fs.existsSync(sessionLogPath)) {
      fs.writeFileSync(sessionLogPath, '# Session Log\n\n', 'utf8');
    }
    if (!quiet) console.log(`Initialized handoff at ${handoffPath}`);
    return { handoffPath };
  }

  if (subcommand === 'archive') {
    if (!fs.existsSync(handoffPath)) {
      if (!quiet) console.log('No active HANDOFF.md to archive.');
      return { archivedTo: null };
    }
    const datePrefix = new Date().toISOString().slice(0, 10);
    const safeSlug = String(slug || 'session').replace(/[^a-zA-Z0-9_-]/g, '-');
    ensureDir(archiveDir, false);
    const dest = path.join(archiveDir, `${datePrefix}-${safeSlug}.md`);
    fs.copyFileSync(handoffPath, dest);
    fs.writeFileSync(handoffPath, EMPTY_HANDOFF, 'utf8');
    if (!quiet) console.log(`Archived handoff to ${dest} and reset ${handoffPath}`);
    return { archivedTo: dest };
  }

  const globalContent = fs.existsSync(globalActivePath) ? fs.readFileSync(globalActivePath, 'utf8').trim() : '';
  const wsContent = fs.existsSync(handoffPath) ? fs.readFileSync(handoffPath, 'utf8').trim() : '';
  if (!quiet) {
    console.log('=== Cross-Agent Handoff Status ===');
    console.log(`Global active-context (${globalActivePath}): ${globalContent ? 'present' : 'missing'}`);
    console.log(`Workspace HANDOFF.md (${handoffPath}): ${wsContent ? 'present' : 'missing'}`);
    if (wsContent) console.log('\n' + wsContent);
  }
  return { globalActivePath, handoffPath, globalContent, wsContent };
}
