// Clicks through the built UI in a hidden window, with preload.cjs in place of the real service.
// Run it with "npm run test:ui".
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const HELPERS = `
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (find, what) => {
    for (let i = 0; i < 100; i += 1) {
      const found = find();
      if (found) return found;
      await pause(30);
    }
    throw new Error('Not found: ' + what);
  };
  const button = (text) => until(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text) && !b.disabled), 'button ' + text);
  const click = async (text) => { (await button(text)).click(); await pause(60); };
  const element = (selector) => until(() => document.querySelector(selector), selector);
  const type = async (el, value) => {
    const { prototype } = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await pause(60);
  };
  const answerConfirm = (answer) => { window.confirmed = []; window.confirm = (text) => { window.confirmed.push(text); return answer; }; };
  answerConfirm(true);
`;

const TESTS = {
  'New Subagent starts with an empty form': async (run) => {
    assert.equal(await run(`await click('Hooks'); await click('New Subagent'); return (await element('input[placeholder="security-auditor"]')).value;`), '');
  },
  'a failed action is reported and keeps the dialog open': async (run) => {
    const result = await run(`
      await click('Skills'); await click('New Skill');
      const [name, description] = (await element('dialog')).querySelectorAll('input');
      await type(name, 'x'); await type(description, 'd'); await click('Create');
      const alert = await element('[role=alert]');
      return { message: alert.textContent, open: document.querySelector('dialog').open, modal: document.querySelector('dialog').matches(':modal') };`);
    assert.deepEqual(result, { message: 'A skill called "x" already exists.', open: true, modal: true });
  },
  'a dialog closes on Escape': async (run) => {
    assert.equal(
      await run(`await click('MCP'); await click('Add MCP Server');
        (await element('dialog')).dispatchEvent(new Event('cancel', { cancelable: true })); await pause(60);
        return document.querySelector('dialog') === null;`),
      true
    );
  },
  'deleting asks first': async (run) => {
    const result = await run(`
      await click('MCP'); const del = await element('[aria-label="Delete git"]');
      answerConfirm(false); del.click(); await pause(60); const declined = testCalls.of('deleteMcpServer').length;
      answerConfirm(true); del.click(); await pause(60);
      return { declined, accepted: testCalls.of('deleteMcpServer').length };`);
    assert.deepEqual(result, { declined: 0, accepted: 1 });
  },
  'adding a server does not silently replace one with the same ID': async (run) => {
    assert.equal(
      await run(`await click('MCP'); await click('Add MCP Server'); await type(await element('input[placeholder=context7]'), 'git');
        answerConfirm(false); await click('Save Server'); return testCalls.of('upsertMcpServer').length;`),
      0
    );
  },
  'a broken mcp.json does not leave the rules of another scope on screen': async (run) => {
    const saved = await run(`
      await click('Rules'); await element('textarea'); await click('Workspace');
      const editor = await until(() => [...document.querySelectorAll('textarea')].find((t) => t.value === 'Rules of workspace'), 'the rules of the workspace');
      await type(editor, editor.value + ', edited'); await click('Save & Sync');
      return testCalls.of('saveRules');`);
    assert.deepEqual(saved, [{ scope: 'workspace', workspace: '/repo', content: 'Rules of workspace, edited' }]);
  },
  'leaving a page with unsaved edits asks first': async (run) => {
    const result = await run(`
      await click('Rules'); await type(await element('textarea'), 'Unsaved'); answerConfirm(false);
      await click('Skills'); const kept = document.querySelector('textarea')?.value; const asked = window.confirmed.length;
      answerConfirm(true); await click('Skills'); await button('New Skill'); answerConfirm(false); await click('Overview');
      return { kept, asked, askedAgain: window.confirmed.length };`);
    assert.deepEqual(result, { kept: 'Unsaved', asked: 1, askedAgain: 0 });
  },
  'the onesetup command is installed and removed with one click': async (run) => {
    const result = await run(`
      const offered = (await button('Install command')).closest('section').textContent.includes('/home/.zshrc');
      await click('Install command');
      await until(() => ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Install command'), 'the offer to go away');
      await click('Overview'); await click('Remove command'); await button('Install command');
      return { offered, installs: testCalls.of('installTerminalCommand').length, removals: testCalls.of('removeTerminalCommand').length };`);
    assert.deepEqual(result, { offered: true, installs: 1, removals: 1 });
  },
  'the offer to install the command can be dismissed, and stays on Overview': async (run) => {
    const offered = await run(`
      await click('Not now'); await click('Skills'); await button('New Skill');
      const offered = document.body.textContent.includes('Install command');
      await click('Overview'); await button('Install command');
      return offered;`);
    assert.equal(offered, false);
  },
  'the preview of a handoff can be closed without continuing': async (run) => {
    const result = await run(`
      const note = () => document.querySelector('#review-note');
      await click('Review the handoff'); await element('#review-note');
      await click('Cancel'); const cancelled = note() === null && window.confirmed.length === 0;
      await click('Review the handoff'); await type(await element('#review-note'), 'Edited');
      const close = await element('[aria-label="Close preview"]');
      answerConfirm(false); close.click(); await pause(60); const kept = note()?.value;
      answerConfirm(true); close.click(); await pause(60); const closed = note() === null;
      await click('Review the handoff'); const fresh = (await element('#review-note')).value;
      return { cancelled, kept, closed, fresh, started: testCalls.of('switchAgent').filter((c) => !c.dryRun).length };`);
    assert.deepEqual(result, { cancelled: true, kept: 'Edited', closed: true, fresh: 'Note to review', started: 0 });
  },
  'a long skill scrolls inside its own box': async (run) => {
    const result = await run(`
      await click('Skills'); await until(() => document.body.textContent.includes('Skill text'), 'the skill');
      const text = await element('[aria-label="SKILL.md"]'); const page = document.querySelector('main');
      text.scrollTop = 200;
      return { scrolled: text.scrollTop, fits: text.getBoundingClientRect().bottom <= window.innerHeight, page: page.scrollHeight <= page.clientHeight + 200 };`);
    assert.deepEqual(result, { scrolled: 200, fits: true, page: true });
  },
  'a workspace shows what it gets from the global setup': async (run) => {
    const result = await run(`
      const badge = async () => (await button('Skills')).textContent;
      await click('Skills'); await until(() => document.body.textContent.includes('Skill text'), 'the global skill');
      const globalBadge = await badge(); const globalList = document.querySelector('[aria-label="Global skills"]');
      await click('Workspace'); const list = await element('[aria-label="Global skills"]');
      const workspaceBadge = await badge(); const listed = list.textContent.includes('shared-skill');
      await click('Edit in Global'); await until(() => document.body.textContent.includes('Skill text'), 'the global page');
      return { globalBadge, globalList, workspaceBadge, listed };`);
    assert.deepEqual(result, { globalBadge: 'Skills0', globalList: null, workspaceBadge: 'Skills0 + 1', listed: true });
  },
  'a backup is read from the selected workspace': async (run) => {
    const result = await run(`
      await click('Workspace'); await click('Diff & Backups'); await click('a.md');
      await until(() => document.body.textContent.includes('Backup text'), 'the backup');
      return testCalls.of('readBackupFile');`);
    assert.deepEqual(result, [{ scope: 'workspace', workspace: '/repo', filePath: '/b/a.md' }]);
  },
};

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-ui-'));
app.setPath('userData', userData);

app.whenReady().then(async () => {
  let failed = 0;
  for (const [name, body] of Object.entries(TESTS)) {
    const win = new BrowserWindow({
      show: false,
      width: 1320,
      height: 860,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
    });
    try {
      const problems = [];
      win.webContents.on('console-message', (details) => {
        if (details.level === 'error') problems.push(details.message);
      });
      await win.loadFile(path.join(__dirname, '..', '..', 'dist-renderer', 'index.html'));
      await body((code) => win.webContents.executeJavaScript(`(async () => { ${HELPERS} ${code} })()`));
      assert.deepEqual(problems, [], 'the page logged errors');
      console.log(`ok - ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`not ok - ${name}\n${err instanceof Error ? err.message : String(err)}`);
    }
    win.destroy();
  }
  app.exit(failed > 0 ? 1 : 0);
});
// Closing the window of one test must not end the run.
app.on('window-all-closed', () => undefined);
