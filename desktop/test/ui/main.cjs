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
  'Home shows local context savings separately from provider usage': async (run) => {
    const result = await run(`
      const panel = await element('section[aria-labelledby="context-savings"]');
      const table = await element('section[aria-labelledby="context-savings"] table');
      const provider = await element('section[aria-label="Provider-reported usage"]');
      const rows = Array.from(table.tBodies[0].rows).map((row) => row.cells[0].textContent);
      const actual = provider.textContent.includes('950 input');
      const separate = !table.textContent.includes('950 input');
      const estimate = panel.textContent.includes('Estimated input tokens saved');
      await click('Refresh savings');
      const reads = testCalls.of('getContextSavings').length;
      await click('Only repo');
      await until(() => !document.getElementById('context-savings'), 'global savings leave the workspace view');
      return { rows, actual, separate, estimate, reads };`);
    assert.deepEqual(result, { rows: ['Claude Code', 'Codex'], actual: true, separate: true, estimate: true, reads: 2 });
  },
  'Home lets the user switch context optimization parts and command groups on and off': async (run) => {
    const result = await run(`
      const panel = await element('section[aria-labelledby="context-settings"]');
      const state = (label) => panel.querySelector('[role=switch][aria-label="' + label + '"]');
      await until(() => state('Test runners'), 'the settings load');
      const before = {
        main: state('Shorter tool output').getAttribute('aria-checked'),
        auto: state('Claude Code auto mode').getAttribute('aria-checked'),
        codex: state('Codex').getAttribute('aria-checked'),
        cursor: state('Cursor').getAttribute('aria-checked'),
        tests: state('Test runners').getAttribute('aria-checked'),
        files: state('Files and search').disabled,
        codexNotice: panel.textContent.includes('Needs one-time approval in Codex'),
      };
      await click('Open Codex to approve');
      const openedCodex = panel.textContent.includes('Opened Codex CLI and copied /hooks');
      await click('Check approval');
      const stillWaiting = panel.textContent.includes('Still waiting for approval in Codex');
      await click('Copy /hooks');
      const copied = panel.textContent.includes('Copied /hooks');
      const copyCalls = testCalls.of('copyText');
      const antigravity = Boolean(state('Antigravity'));
      const copilot = Boolean(state('GitHub Copilot'));
      state('Test runners').click();
      await until(() => state('Test runners').getAttribute('aria-checked') === 'false', 'tests switch turns off');
      state('Claude Code auto mode').click();
      await until(() => state('Claude Code auto mode').getAttribute('aria-checked') === 'true', 'auto mode turns on');
      state('Cursor').click();
      await until(() => state('Cursor').getAttribute('aria-checked') === 'true', 'cursor turns on');
      state('Codex').click();
      await until(() => state('Codex').getAttribute('aria-checked') === 'false', 'codex turns off');
      const codexNoticeAfter = panel.textContent.includes('Needs one-time approval in Codex');
      const calls = testCalls.of('setContextSetting');
      state('Shorter command output').click();
      await until(() => !panel.querySelector('section[aria-label="Command groups"]'), 'groups hide when shell is off');
      state('Shorter tool output').click();
      await until(() => !panel.querySelector('[aria-label="Parts"]'), 'parts hide when the main switch is off');
      return { before, openedCodex, stillWaiting, copied, copyCalls, antigravity, copilot, codexNoticeAfter, calls, off: panel.textContent.includes('Turned off') };`);
    assert.deepEqual(result, {
      before: { main: 'true', auto: 'false', codex: 'true', cursor: 'false', tests: 'true', files: true, codexNotice: true },
      openedCodex: true,
      stillWaiting: true,
      copied: true,
      copyCalls: ['/hooks'],
      antigravity: true,
      copilot: true,
      codexNoticeAfter: false,
      calls: [
        { name: 'tests', enabled: false },
        { name: 'auto-mode', enabled: true },
        { name: 'cursor', enabled: true },
        { name: 'codex', enabled: false },
      ],
      off: true,
    });
  },
  'Home offers one-click context setup actions when backend, tracking, or optimization is off': async (run) => {
    const result = await run(`
      testFiles.setContextState({ shellBackend: 'missing', emptySavings: true, enabled: true, metrics: false });
      await click('Install shell backend');
      await click('Resume tracking');
      testFiles.setContextState({ emptySavings: true, enabled: false, metrics: true });
      await click('Turn on savings');
      await until(() => document.querySelector('[role=switch][aria-label="Shorter tool output"]')?.getAttribute('aria-checked') === 'true', 'settings card updates with savings card');
      testFiles.setContextState({ emptySavings: false, enabled: true, metrics: false });
      await click('Resume tracking');
      return testCalls.of('setContextSetting');`);
    assert.deepEqual(result, [
      { name: 'enabled', enabled: true },
      { name: 'metrics', enabled: true },
      { name: 'enabled', enabled: true },
      { name: 'metrics', enabled: true },
    ]);
  },
  'New Subagent starts with an empty form': async (run) => {
    assert.equal(await run(`await click('Hooks'); await click('New subagent'); return (await element('input[placeholder="security-auditor"]')).value;`), '');
  },
  'a failed action is reported and keeps the dialog open': async (run) => {
    const result = await run(`
      await click('Skills'); await click('New skill');
      const [name, description] = (await element('dialog')).querySelectorAll('input');
      await type(name, 'x'); await type(description, 'd'); await click('Create');
      const alert = await element('[role=alert]');
      return { message: alert.textContent, open: document.querySelector('dialog').open, modal: document.querySelector('dialog').matches(':modal') };`);
    assert.deepEqual(result, { message: 'A skill called "x" already exists.', open: true, modal: true });
  },
  'a dialog closes on Escape': async (run) => {
    assert.equal(
      await run(`await click('MCP'); await click('Add MCP server');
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
      await run(`await click('MCP'); await click('Add MCP server'); await type(await element('input[placeholder=context7]'), 'git');
        answerConfirm(false); await click('Save'); return testCalls.of('upsertMcpServer').length;`),
      0
    );
  },
  'a broken mcp.json does not leave the rules of another scope on screen': async (run) => {
    const saved = await run(`
      await click('Instructions'); await element('textarea'); await click('Only repo');
      const editor = await until(() => [...document.querySelectorAll('textarea')].find((t) => t.value === 'Rules of workspace'), 'the rules of the workspace');
      await type(editor, editor.value + ', edited'); await click('Save and update agents');
      return testCalls.of('saveRules');`);
    assert.deepEqual(saved, [{ scope: 'workspace', workspace: '/repo', content: 'Rules of workspace, edited' }]);
  },
  'a change on disk shows up by itself and never replaces unsaved edits': async (run) => {
    const result = await run(`
      await click('Instructions');
      const editor = () => document.querySelector('textarea');
      await until(() => editor()?.value === 'Rules of global', 'the saved rules');
      testFiles.changeRules('Changed by the CLI');
      await until(() => editor().value === 'Changed by the CLI', 'the new text without Refresh');
      const refreshEnabled = !(await button('Refresh')).disabled;
      await type(editor(), 'My unsaved edit');
      const readsBefore = testCalls.of('getRules').length;
      testFiles.changeRules('Changed again');
      await pause(300);
      const kept = editor().value;
      const readWhileEditing = testCalls.of('getRules').length > readsBefore;
      // Going back to the saved text ends the edit, and the waiting change appears.
      await type(editor(), 'Changed by the CLI');
      await until(() => editor().value === 'Changed again', 'the change that waited');
      return { refreshEnabled, kept, readWhileEditing };`);
    assert.deepEqual(result, { refreshEnabled: true, kept: 'My unsaved edit', readWhileEditing: false });
  },
  'a reload does not overwrite a subagent being edited': async (run) => {
    const result = await run(`
      await click('Hooks'); await click('New subagent');
      const name = await element('input[placeholder="security-auditor"]');
      await type(name, 'my-helper');
      testFiles.changeRules('Changed elsewhere');
      await pause(300);
      answerConfirm(false);
      await click('Instructions');
      return { kept: document.querySelector('input[placeholder="security-auditor"]')?.value, asked: window.confirmed.length };`);
    assert.deepEqual(result, { kept: 'my-helper', asked: 1 });
  },
  'leaving a page with unsaved edits asks first': async (run) => {
    const result = await run(`
      await click('Instructions'); await type(await element('textarea'), 'Unsaved'); answerConfirm(false);
      await click('Skills'); const kept = document.querySelector('textarea')?.value; const asked = window.confirmed.length;
      answerConfirm(true); await click('Skills'); await button('New skill'); answerConfirm(false); await click('Home');
      return { kept, asked, askedAgain: window.confirmed.length };`);
    assert.deepEqual(result, { kept: 'Unsaved', asked: 1, askedAgain: 0 });
  },
  'the onesetup command is installed and removed with one click': async (run) => {
    const result = await run(`
      const offered = (await button('Install command')).closest('section').textContent.includes('/home/.zshrc');
      await click('Install command');
      await until(() => ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Install command'), 'the offer to go away');
      await click('Home'); await click('Remove command'); await button('Install command');
      return { offered, installs: testCalls.of('installTerminalCommand').length, removals: testCalls.of('removeTerminalCommand').length };`);
    assert.deepEqual(result, { offered: true, installs: 1, removals: 1 });
  },
  'a page that has no setup to choose does not offer the choice': async (run) => {
    const result = await run(`
      const choice = () => document.querySelector('[role=group][aria-label="Setup for"]') !== null;
      const home = choice(); await click('Continue work'); const work = choice(); await click('Skills');
      return { home, work, skills: choice() };`);
    assert.deepEqual(result, { home: true, work: false, skills: true });
  },
  'a change that agents do not have yet is shown and applied from Home': async (run) => {
    const result = await run(`
      await click('Only repo'); await click('Show the changes first');
      const shown = (await element('[aria-label="List of changes"]')).textContent;
      await click('Update agents');
      return { shown, calls: testCalls.of('syncNow').map((c) => [c.scopeAll, c.dryRun ?? false]) };`);
    assert.deepEqual(result, { shown: 'updated CLAUDE.md', calls: [['workspace', true], ['workspace', false]] });
  },
  'a conflict on Home lets users locate both files and run sync after merging': async (run) => {
    const result = await run(`
      await click('Locate agent file'); await click('Locate shared file');
      const before = testCalls.of('syncNow').length;
      await click('Update agents');
      return { paths: testCalls.of('openPathInExplorer'), before, scope: testCalls.of('syncNow')[0]?.scopeAll };`);
    assert.deepEqual(result, { paths: ['/home/.codex/AGENTS.md', '/home/.agents/AGENTS.md'], before: 0, scope: 'global' });
  },
  'an MCP conflict has file actions and type-specific guidance': async (run) => {
    const result = await run(`
      const row = await until(() => [...document.querySelectorAll('li')].find((li) => li.textContent.includes('a different MCP server')), 'MCP conflict');
      for (const action of row.querySelectorAll('button')) action.click();
      return { guidance: row.textContent.includes('give the shared server a different ID'), paths: testCalls.of('openPathInExplorer') };`);
    assert.deepEqual(result, { guidance: true, paths: ['/home/.codex/config.toml', '/home/.agents/mcp.json'] });
  },
  'the selected Markdown conflict auto-merges only after confirmation': async (run) => {
    const result = await run(`
      answerConfirm(false); await click('Merge and sync');
      const declined = testCalls.of('mergeTextConflict').length;
      answerConfirm(true); await click('Merge and sync');
      return { declined, calls: testCalls.of('mergeTextConflict'), otherSyncs: testCalls.of('syncNow').length };`);
    assert.deepEqual(result, {
      declined: 0,
      calls: [{ scope: 'global', workspace: '/repo', message: '[global] /home/.codex/AGENTS.md has its own instructions that are not in AGENTS.md' }],
      otherSyncs: 0,
    });
  },
  'memory conflicts identify the affected project and Home shows sync warnings': async (run) => {
    const result = await run(`
      await click('Memory & soul'); await click('Sync memory now');
      const panel = await element('[aria-label="Memory sync conflicts"]');
      const project = panel.querySelector('h3').textContent;
      const conflict = panel.textContent.includes('/watched/.claude/CLAUDE.md');
      await click('Review on Home');
      const warnings = (await element('[aria-label="Sync warnings"]')).textContent;
      return { project, conflict, warnings, reportsSuccess: document.body.textContent.includes('Agents are up to date') };`);
    assert.deepEqual(result, { project: '/watched', conflict: true, warnings: '[workspace] Hermes MCP servers were not synced: invalid YAML', reportsSuccess: false });
  },
  'an agent that is not installed does not make a skill look unfinished': async (run) => {
    const result = await run(`
      await click('Skills'); await until(() => document.body.textContent.includes('Skill text'), 'the skill');
      return { done: document.querySelectorAll('[aria-label="Your agents have it"]').length, cursor: document.body.textContent.includes('Cursor: not yet') };`);
    assert.deepEqual(result, { done: 1, cursor: false });
  },
  'the preview of a handoff can be closed without continuing': async (run) => {
    const result = await run(`
      const note = () => document.querySelector('#review-note');
      await click('Continue work'); await click('Preview'); await element('#review-note');
      await click('Cancel'); const cancelled = note() === null && window.confirmed.length === 0;
      await click('Preview'); await type(await element('#review-note'), 'Edited');
      const close = await element('[aria-label="Close preview"]');
      answerConfirm(false); close.click(); await pause(60); const kept = note()?.value;
      answerConfirm(true); close.click(); await pause(60); const closed = note() === null;
      await click('Preview'); const fresh = (await element('#review-note')).value;
      return { cancelled, kept, closed, fresh, started: testCalls.of('switchAgent').filter((c) => !c.dryRun).length };`);
    assert.deepEqual(result, { cancelled: true, kept: 'Edited', closed: true, fresh: 'Note to review', started: 0 });
  },
  'a save-only handoff previews a save and submits without opening an agent': async (run) => {
    const result = await run(`
      await click('Continue work');
      const launch = await element('select:has(option[value="none"])');
      launch.value = 'none';
      launch.dispatchEvent(new Event('change', { bubbles: true }));
      await click('Preview');
      await element('#review-note');
      const description = document.body.textContent;
      await click('Save the note');
      return {
        describesSave: description.includes('saves the note for you to use'),
        describesLaunch: /It starts on the task|It only opens/.test(description),
        calls: testCalls.of('switchAgent').map(({ dryRun, open }) => [dryRun ?? false, open]),
      };`);
    assert.deepEqual(result, { describesSave: true, describesLaunch: false, calls: [[true, false], [false, false]] });
  },
  'the watcher reports success only when it is running': async (run) => {
    const result = await run(`
      const text = () => document.body.textContent;
      await click('Memory & soul'); await click('Start now');
      const stopped = text().includes('Not running');
      const error = (await element('[role=alert]')).textContent;
      await click('Start now');
      await button('Stop for now');
      return { stopped, error, running: text().includes('Running (process 123)'), started: text().includes('Started.') };`);
    assert.deepEqual(result, { stopped: true, error: 'The watcher did not start.', running: true, started: true });
  },
  'a long skill scrolls inside its own box': async (run) => {
    const result = await run(`
      await click('Skills'); await until(() => document.body.textContent.includes('Skill text'), 'the skill');
      const text = await element('[aria-label="SKILL.md"]'); const page = document.querySelector('main');
      text.scrollTop = 200;
      // The box must be no taller than the window, so it scrolls inside itself. Its position on the page changes with the layout above it.
      return { scrolled: text.scrollTop, fits: text.getBoundingClientRect().height <= window.innerHeight, page: page.scrollHeight <= page.clientHeight + 200 };`);
    assert.deepEqual(result, { scrolled: 200, fits: true, page: true });
  },
  'a workspace shows what it gets from the global setup': async (run) => {
    const result = await run(`
      const badge = async () => (await button('Skills')).lastElementChild.textContent;
      await click('Skills'); await until(() => document.body.textContent.includes('Skill text'), 'the global skill');
      const globalBadge = await badge(); const globalList = document.querySelector('[aria-label="From All projects: skills"]');
      await click('Only repo'); const list = await element('[aria-label="From All projects: skills"]');
      const workspaceBadge = await badge(); const listed = list.textContent.includes('shared-skill');
      await click('Edit in All projects'); await until(() => document.body.textContent.includes('Skill text'), 'the global page');
      return { globalBadge, globalList, workspaceBadge, listed };`);
    assert.deepEqual(result, { globalBadge: '1', globalList: null, workspaceBadge: '1', listed: true });
  },
  'a backup is read from the selected workspace': async (run) => {
    const result = await run(`
      await click('Only repo'); await click('Undo & backups'); await click('a.md');
      await until(() => document.body.textContent.includes('Backup text'), 'the backup');
      return testCalls.of('readBackupFile');`);
    assert.deepEqual(result, [{ scope: 'workspace', workspace: '/repo', filePath: '/b/a.md' }]);
  },
  'Undo lists the files it skipped after refreshing backups': async (run) => {
    const result = await run(`
      await click('Only repo'); await click('Undo & backups'); await click('Undo this change');
      return (await element('[aria-label="Skipped files"]')).textContent;`);
    assert.match(result, /\/repo\/a\.md was changed after this backup was made/);
  },
  'the light and dark versions are remembered, and small text is readable in both': async (run) => {
    const result = await run(`
      const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const brightness = (name) => {
        const probe = document.body.appendChild(document.createElement('i'));
        probe.style.color = 'var(--' + name + ')';
        pen.fillStyle = getComputedStyle(probe).color;
        probe.remove();
        pen.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...pen.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const contrast = (a, b) => { const [x, y] = [brightness(a), brightness(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
      const texts = ['foreground', 'muted-foreground', 'link', 'success', 'warning', 'destructive', 'info'];
      const pairs = [['primary-foreground', 'primary'], ['primary-foreground', 'primary-hover'], ['muted-foreground', 'muted'],
        ...texts.flatMap((t) => [[t, 'background'], [t, 'card'], [t, 'sidebar']])];
      const look = () => ({ dark: brightness('background') < 0.1, saved: localStorage.getItem('onesetup:theme'),
        hard: pairs.map(([a, b]) => [a, b, contrast(a, b)]).filter(([, , c]) => c < 4.5).map(([a, b, c]) => a + ' on ' + b + ': ' + c.toFixed(2)) });
      await click('Light'); const light = look();
      await click('Dark'); const dark = look();
      await click('Auto'); const auto = { saved: look().saved, forced: document.documentElement.dataset.theme ?? null };
      return { light, dark, auto, font: (await document.fonts.load('12px "Roboto Condensed"')).length };`);
    assert.deepEqual(result, {
      light: { dark: false, saved: 'light', hard: [] },
      dark: { dark: true, saved: 'dark', hard: [] },
      auto: { saved: 'system', forced: null },
      font: 1,
    });
  },
};

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-ui-'));
app.setPath('userData', userData);

app.whenReady().then(async () => {
  let failed = 0;
  for (const [index, [name, body]] of Object.entries(TESTS).entries()) {
    const win = new BrowserWindow({
      show: false,
      width: 1320,
      height: 860,
      webPreferences: { partition: `onesetup-ui-${index}`, preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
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
