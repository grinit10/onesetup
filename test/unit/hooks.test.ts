import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getTemplatePath } from '../../src/templates/index.js';

const gitHook = getTemplatePath('guard-dangerous-git.mjs');
const memHook = getTemplatePath('session-memory-inject.mjs');

function runHook(
  scriptPath: string,
  payload: Record<string, unknown>,
  { cwd = process.cwd(), env = process.env }: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [scriptPath], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    cwd,
    env,
  });
}

test('guard-dangerous-git enforces Antigravity protojson allow/deny contract', () => {
  const denyRes = runHook(gitHook, {
    hookEventName: 'PreToolUse',
    toolCall: { name: 'run_command', args: { CommandLine: 'git reset --hard HEAD' } },
  });
  assert.equal(denyRes.status, 0);
  const denyJson = JSON.parse(denyRes.stdout) as { decision: string; reason: string };
  assert.equal(denyJson.decision, 'deny');
  assert.match(denyJson.reason, /git reset --hard/);

  const allowRes = runHook(gitHook, {
    hookEventName: 'PreToolUse',
    toolCall: { name: 'run_command', args: { CommandLine: 'git status -sb' } },
  });
  assert.equal(allowRes.status, 0);
  assert.deepEqual(JSON.parse(allowRes.stdout), { decision: 'allow' });
});

test('guard-dangerous-git enforces Claude/Codex exit code 2 block contract', () => {
  const blockRes = runHook(gitHook, {
    tool_input: { command: 'git push --force origin main' },
  });
  assert.equal(blockRes.status, 2);
  assert.match(blockRes.stderr, /BLOCKED/);

  const okRes = runHook(gitHook, {
    tool_input: { command: 'git status' },
  });
  assert.equal(okRes.status, 0);
});

test('session-memory-inject emits Antigravity injectSteps and Claude/Codex text when HANDOFF.md is populated', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-hook-home-'));
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-hook-repo-'));
  try {
    const handoffDir = path.join(tmpRepo, '.agents', 'memory', 'local');
    fs.mkdirSync(handoffDir, { recursive: true });
    const handoffFile = path.join(handoffDir, 'HANDOFF.md');
    fs.writeFileSync(handoffFile, '# Active Cross-Agent Handoff\n\n- **Goal:** Finish OAuth PKCE migration across web and mobile.\n');
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome };

    const agyRes = runHook(
      memHook,
      { hookEventName: 'SessionStart', workspacePaths: [tmpRepo] },
      { cwd: path.join(tmpRepo, '.agents'), env }
    );
    assert.equal(agyRes.status, 0);
    const agyJson = JSON.parse(agyRes.stdout) as {
      injectSteps: Array<{ systemMessage: { systemMessage: string } }>;
    };
    assert.match(agyJson.injectSteps[0]?.systemMessage.systemMessage ?? '', /OAuth PKCE migration/);

    const ccRes = runHook(memHook, { session_id: 'abc', cwd: tmpRepo }, { cwd: tmpRepo, env });
    assert.equal(ccRes.status, 0);
    assert.match(ccRes.stdout, /OAuth PKCE migration/);

    fs.writeFileSync(handoffFile, '# Active Cross-Agent Handoff\n\n<!-- placeholder only -->\n');
    const idleAgy = runHook(
      memHook,
      { hookEventName: 'SessionStart', workspacePaths: [tmpRepo] },
      { cwd: path.join(tmpRepo, '.agents'), env }
    );
    assert.equal(idleAgy.status, 0);
    assert.deepEqual(JSON.parse(idleAgy.stdout), {});
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});
