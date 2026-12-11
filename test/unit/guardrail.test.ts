import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import test from 'node:test';
import { getTemplatePath } from '../../src/templates/index.js';

function run(payload: Record<string, unknown>): { status: number | null; stdout: string } {
  return spawnSync(process.execPath, [getTemplatePath('guard-dangerous-git.mjs')], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
}

const BLOCKED = [
  'git push --force origin main',
  'git push -f',
  'git push --force-with-lease=main',
  'git push origin +main',
  'git reset --hard',
  'git -C . reset --hard',
  'git -c core.x=y reset -q --hard HEAD~1',
  'cd repo && git reset --hard',
  'echo ok; sudo git clean --force -d',
  'git clean -fdx',
  'git branch -D topic',
  'git branch --delete --force topic',
  'git checkout .',
  'git checkout -- .',
  'git checkout -f main',
  'git switch --discard-changes main',
  'git restore .',
  'git restore --staged --worktree .',
  'bash -c "git reset --hard"',
  'echo "$(git reset --hard)"',
  'bash <<EOF\ngit reset --hard\nEOF',
  '"C:\\Program Files\\Git\\bin\\git.exe" reset --hard',
  'GIT_DIR=x git reset --hard',
  'rm -rf /',
  'rm -rf /*',
  'rm -r -f ~',
  'rm -fr "$HOME"',
  'rm --recursive --force ~/',
  'rm -rf C:\\',
  'Remove-Item -Recurse -Force $env:USERPROFILE',
  `rm -rf "${os.homedir()}"`,
  `rm -rf "${os.homedir().replace(/\\/g, '/')}/"`,
  'rm -rf /home/someone',
  'rm -rf /c/Users/someone',
  'Remove-Item -Recurse -Force "C:\\Users\\someone"',
  'timeout 5 git reset --hard',
  'timeout -k 5 --signal=KILL 10s git clean -fd',
  'git stash clear',
  'git push origin :topic',
  'git push origin --delete topic',
  'git push -d origin topic',
];

const ALLOWED = [
  'git status',
  'git push origin main',
  'git push --follow-tags',
  'git push origin feature-f',
  'git reset --soft HEAD~1',
  'git clean -n',
  'git clean -nfd',
  'git branch -d merged',
  'git checkout -b topic',
  'git checkout -- src/one-file.ts',
  'git restore --staged .',
  'git commit -m "docs: explain git reset --hard"',
  "git commit -F - <<'EOF'\nfix: stop using git push --force\nEOF",
  'git commit -m "$(cat <<\'EOF\'\ngit reset --hard is blocked\nEOF\n)"',
  'grep -rn "git clean -f" docs # git reset --hard',
  'rm -rf node_modules',
  'rm -rf /home/someone/app/dist',
  'timeout 5 git status',
  'git stash',
  'git stash drop',
  'git push origin main:main',
  'git push --dry-run origin --delete topic',
  'rm -rf ~/projects/app/dist',
  'rm -rf C:\\Projects\\app\\dist',
];

for (const command of BLOCKED) {
  test(`blocks: ${JSON.stringify(command)}`, () => assert.equal(run({ tool_input: { command } }).status, 2));
}
for (const command of ALLOWED) {
  test(`allows: ${JSON.stringify(command)}`, () => assert.equal(run({ tool_input: { command } }).status, 0));
}

test('checks commands that arrive as a list of words', () => {
  const status = (command: string[]): number | null => run({ tool_input: { command } }).status;
  assert.equal(status(['bash', '-lc', 'git reset --hard']), 2);
  assert.equal(status(['git', 'reset', '--hard']), 2);
  assert.equal(status(['git reset --hard']), 2);
  assert.equal(status(['git', 'commit', '-m', 'docs; git reset --hard']), 0);
});

test('answers Cursor in its own format', () => {
  const ask = (command: string): unknown => JSON.parse(run({ hook_event_name: 'beforeShellExecution', command }).stdout);
  assert.deepEqual(ask('git status'), {});
  assert.equal((ask('git reset --hard') as { permission: string }).permission, 'deny');
});
