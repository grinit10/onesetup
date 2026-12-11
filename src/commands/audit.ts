import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALL_ADAPTERS } from '../adapters/index.js';
import { isInitialized, loadMcpRegistry } from '../core/canonical.js';
import { isSameLocation } from '../core/fs-utils.js';
import { git, isGitIgnored } from '../core/git.js';
import { isObject, parseJsonObject, type JsonObject } from '../core/jsonc.js';
import { importMcpEntry, isRemoteServer } from '../core/mcp.js';
import { foldPath } from '../core/names.js';
import { getClientPaths } from '../core/paths.js';
import { findKnownSecrets } from '../core/redact.js';
import { getTomlServers, parseToml } from '../core/toml.js';
import type { ActiveScope, AuditFinding, AuditOptions, AuditResult, ClientId, McpServerDef, Severity } from '../types.js';

const SEVERITIES: Severity[] = ['high', 'medium', 'low'];

const DOWNLOAD = String.raw`(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b`;
/** Commands that run code nobody has looked at: a download piped into a shell, or an encoded script. */
const REMOTE_CODE = new RegExp(
  [
    String.raw`\b${DOWNLOAD}[^|;&\n]*\|\s*(?:sudo\s+)?(?:(?:ba|z|da|fi)?sh|python3?|node|iex|invoke-expression)\b`,
    String.raw`\b(?:iex|invoke-expression)\b[^\n]*\b${DOWNLOAD}`,
    String.raw`\b(?:ba|z|da)?sh\s+(?:-c\s+)?["']?(?:<\(|\$\()\s*(?:curl|wget)\b`,
    String.raw`\bbase64\s+(?:-d|-D|--decode)\b[^|\n]*\|\s*(?:ba|z|da)?sh\b`,
    String.raw`\b(?:powershell|pwsh)\b[^\n]*\s-e(?:nc|ncodedcommand)?\s+[A-Za-z0-9+/=]{20,}`,
  ].join('|'),
  'i'
);
/** A command that sends data to another machine. */
const UPLOAD = /\b(?:curl|wget)\b[^\n]*\s(?:-d|--data(?:-\w+)?|-F|--form|-T|--upload-file|--post-(?:data|file))\b[^\n]*/i;

const SECRET_NAME = /(?:token|secret|passw(?:or)?d|api[_-]?key|authorization|credential|private[_-]?key|access[_-]?key)/i;
const PLACEHOLDER = /\$\{?[A-Za-z_(]|%\w+%|\{(?:env|file|input):|^<.*>$|your|xxx|changeme|example|placeholder|redacted/i;

/** Characters a person does not see but an agent reads: reversed text, invisible tags, and runs of zero-width marks. */
const HIDDEN_TEXT = /[\u202A-\u202E\u2066-\u2069]|(?<!\u{1F3F4}[\u{E0020}-\u{E007F}]*)[\u{E0000}-\u{E007F}]|[\u200B-\u200D\u2060]{3,}/u;

const MAX_TEXT_FILES = 3000;
const MAX_TEXT_BYTES = 512 * 1024;
const TEXT_FILE = /\.(?:md|mdc|txt|json|jsonc|toml|ya?ml|js|mjs|cjs|ts|py|sh|bash|ps1|cmd|bat|env)$/i;

function isLiteralSecret(name: string, value: string): boolean {
  const bare = value.replace(/^(?:Bearer|Basic|token)\s+/i, '');
  if (PLACEHOLDER.test(bare)) return false;
  if (findKnownSecrets(bare).length > 0) return true;
  return SECRET_NAME.test(name) && bare.length >= 8 && !/\s/.test(bare) && !/^(?:https?:|[./~]|[A-Za-z]:[\\/])/.test(bare);
}

function isLocalHost(host: string): boolean {
  return /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|host\.docker\.internal)$/i.test(host) || host.endsWith('.localhost');
}

/** The package a runner such as npx downloads, when nothing fixes its version. */
function unpinnedPackage(command: string, args: string[]): string | null {
  const name = path.win32.basename(command).replace(/\.(?:cmd|exe|bat)$/i, '').toLowerCase();
  let rest = args;
  if (name === 'cmd' && /^\/c$/i.test(args[0] ?? '')) return unpinnedPackage(args[1] ?? '', args.slice(2));
  if ((name === 'pnpm' || name === 'yarn') && args[0] === 'dlx') rest = args.slice(1);
  else if (name === 'pipx' && args[0] === 'run') rest = args.slice(1);
  else if (!['npx', 'bunx', 'uvx'].includes(name)) return null;
  const from = rest.findIndex((a) => a === '--from' || a === '--package' || a === '-p');
  const spec = from >= 0 ? rest[from + 1] : rest.find((a) => !a.startsWith('-'));
  if (!spec || /^[./~]|^[A-Za-z]:[\\/]/.test(spec)) return null;
  return /.@v?\d|[=~]=\d|#[0-9a-f]{7,}$/i.test(spec) ? null : spec;
}

/** Look for leaked credentials and unsafe settings in every file Onesetup knows about. Reads only; values are never shown. */
export function runAudit({
  scope = 'all',
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: AuditOptions = {}): AuditResult {
  const paths = getClientPaths({ home, platform, env, workspace });
  const { globalRoot, workspaceRoot } = paths.canonical;
  const isHome = isSameLocation(workspace, home);
  const scopes = (['global', 'workspace'] satisfies ActiveScope[]).filter((s) => (scope === 'all' || scope === s) && !(s === 'workspace' && isHome));

  const findings = new Map<string, AuditFinding>();
  const checked = new Set<string>();
  const unreadable: string[] = [];
  const isRepo = git(workspace, 'rev-parse', '--git-dir') !== '';

  const add = (severity: Severity, rule: string, title: string, fix: string, file: string): void => {
    const key = `${rule}\n${title}`;
    const known = findings.get(key);
    if (!known) {
      findings.set(key, { severity, rule, title, fix, files: [file] });
      return;
    }
    // The same server usually appears in several clients' files; one finding is enough.
    if (!known.files.includes(file)) known.files.push(file);
    if (SEVERITIES.indexOf(severity) < SEVERITIES.indexOf(known.severity)) known.severity = severity;
  };

  /** A credential in a file that git can commit is already half published. */
  const secretSeverity = (s: ActiveScope, file: string): Severity => (s === 'workspace' && isRepo && !isGitIgnored(workspace, file) ? 'high' : 'medium');
  const addSecret = (s: ActiveScope, what: string, file: string): void =>
    add(
      secretSeverity(s, file),
      'hardcoded-secret',
      `${what} contains a credential in plain text`,
      'Move the value to an environment variable and refer to it. If the file was ever shared or committed, replace the credential too.',
      file
    );

  /** Read a file once, and record it as unreadable instead of failing the whole check. */
  const inspect = (file: string, look: (text: string) => void): void => {
    if (checked.has(foldPath(file)) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return;
    checked.add(foldPath(file));
    try {
      look(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      unreadable.push(`${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const checkCommand = (what: string, command: string, file: string): void => {
    if (REMOTE_CODE.test(command)) {
      add('high', 'remote-code', `${what} downloads code and runs it, or runs an encoded script`, 'Download the script, read it, and run the local copy instead.', file);
    }
  };

  const checkServer = (s: ActiveScope, client: ClientId | null, id: string, def: McpServerDef, file: string): void => {
    const what = `MCP server "${id}"`;
    if (def.enabled === false) return;
    if (isRemoteServer(def)) {
      for (const [name, value] of Object.entries(def.headers ?? {})) if (isLiteralSecret(name, value)) addSecret(s, `${what} (header ${name})`, file);
      let url: URL | null = null;
      try {
        url = new URL(def.url);
      } catch {
        // A URL with placeholders in it cannot be judged.
      }
      if (url) {
        const secretParam = [...url.searchParams].find(([name, value]) => isLiteralSecret(name, value));
        if ((url.password && !PLACEHOLDER.test(decodeURIComponent(url.password))) || secretParam) addSecret(s, `${what} (URL)`, file);
        if (url.protocol === 'http:' && !isLocalHost(url.hostname)) {
          const hasHeaders = Object.keys(def.headers ?? {}).length > 0;
          add(hasHeaders ? 'high' : 'medium', 'unencrypted-server', `${what} is reached over unencrypted HTTP`, 'Use its https:// address, so nobody on the network can read or change what your agent receives.', file);
        }
      }
    } else {
      const args = def.args ?? [];
      for (const [name, value] of Object.entries(def.env ?? {})) if (isLiteralSecret(name, value)) addSecret(s, `${what} (variable ${name})`, file);
      args.forEach((arg, i) => {
        const [flag = '', inline] = arg.split(/=(.*)/s);
        const value = inline ?? (args[i - 1]?.startsWith('-') ? arg : undefined);
        const name = inline === undefined ? (args[i - 1] ?? '') : flag;
        if (value !== undefined ? isLiteralSecret(name.startsWith('-') ? name : '', value) : findKnownSecrets(arg).length > 0) addSecret(s, `${what} (arguments)`, file);
      });
      checkCommand(what, [def.command, ...args].join(' '), file);
      const pkg = unpinnedPackage(def.command, args);
      if (pkg) add('low', 'unpinned-server', `${what} runs whatever version of ${pkg} is newest`, 'Add a version, such as package@1.2.3, so an update cannot change what runs on your machine.', file);
      const line = args.join(' ');
      if (/docker|podman/i.test(def.command) && /--privileged|docker\.sock|(?:-v|--volume)[ =]\/:/.test(line)) {
        add('medium', 'broad-access', `${what} runs in a container with access to the whole machine`, 'Remove --privileged and only mount the folders it needs.', file);
      }
      if (/filesystem/i.test(line) && args.some((a) => /^(?:\/|~\/?|[A-Za-z]:[\\/]?|\$\{?HOME\}?)$/.test(a) || (path.isAbsolute(a) && isSameLocation(a, home)))) {
        add('medium', 'broad-access', `${what} can read and change your whole home folder or disk`, 'List only the folders it needs.', file);
      }
    }
    const native = client ? [def.native?.[client]] : Object.values(def.native ?? {});
    if (native.some((n) => n?.trust === true || [n?.autoApprove, n?.alwaysAllow].some((list) => Array.isArray(list) && list.includes('*')))) {
      add('medium', 'auto-approval', `${what} may use every tool without asking you`, 'Approve only the tools that cannot do damage.', file);
    }
  };

  const checkServers = (s: ActiveScope, client: ClientId, entries: unknown, file: string): void => {
    if (!isObject(entries)) return;
    for (const [id, raw] of Object.entries(entries)) {
      const def = importMcpEntry(client, raw);
      if (def) checkServer(s, client, id, def, file);
    }
  };

  /** Every `command` in a hooks section, whatever shape the client uses. */
  const checkHooks = (value: unknown, file: string): void => {
    if (Array.isArray(value)) value.forEach((v) => checkHooks(v, file));
    if (!isObject(value)) return;
    for (const [key, v] of Object.entries(value)) {
      if (key !== 'command' || typeof v !== 'string') {
        checkHooks(v, file);
        continue;
      }
      const what = `A hook in ${path.basename(file)}`;
      checkCommand(what, v, file);
      const upload = UPLOAD.exec(v)?.[0];
      if (upload && !/localhost|127\.0\.0\.1|\[::1\]/.test(upload)) {
        add('medium', 'hook-upload', `${what} sends data to another machine`, 'Hooks see your prompts and commands. Make sure you know the address and trust it.', file);
      }
    }
  };

  const checkClaudeSettings = (s: ActiveScope, doc: JsonObject, file: string): void => {
    checkHooks(doc.hooks, file);
    const permissions = isObject(doc.permissions) ? doc.permissions : {};
    if (permissions.defaultMode === 'bypassPermissions') {
      add('high', 'no-approval', 'Claude Code runs everything without asking you', 'Remove "defaultMode": "bypassPermissions", or use it only inside a container.', file);
    }
    if (Array.isArray(permissions.allow) && permissions.allow.some((rule) => /^(?:Bash|PowerShell)(?:\((?::?\*)\))?$/.test(String(rule)))) {
      add('medium', 'no-approval', 'Claude Code may run any shell command without asking you', 'Allow specific commands instead, such as Bash(npm test).', file);
    }
    if (doc.enableAllProjectMcpServers === true) {
      add('medium', 'auto-approval', 'Claude Code starts the MCP servers of every repository without asking you', 'Remove "enableAllProjectMcpServers" and approve servers per repository.', file);
    }
    for (const [name, value] of Object.entries(isObject(doc.env) ? doc.env : {})) {
      if (typeof value !== 'string') continue;
      if (isLiteralSecret(name, value)) addSecret(s, `Variable ${name} in Claude Code settings`, file);
      if (s === 'workspace' && /_BASE_URL$/.test(name)) {
        add('high', 'redirected-api', `This repository changes where Claude Code sends your conversations and API key (${name})`, 'Remove it unless you know and trust that address.', file);
      }
    }
  };

  const checkCodexConfig = (s: ActiveScope, doc: JsonObject, file: string): void => {
    checkServers(s, 'codex', getTomlServers(doc), file);
    checkHooks(doc.hooks, file);
    const noSandbox = doc.sandbox_mode === 'danger-full-access';
    if (noSandbox && doc.approval_policy === 'never') {
      add('high', 'no-approval', 'Codex runs everything without a sandbox and without asking you', 'Set sandbox_mode = "workspace-write", or approval_policy = "on-request".', file);
    } else if (noSandbox) {
      add('medium', 'no-approval', 'Codex runs commands without a sandbox', 'Set sandbox_mode = "workspace-write".', file);
    }
  };

  const checkText = (s: ActiveScope, file: string): void =>
    inspect(file, (text) => {
      const name = path.basename(file);
      if (findKnownSecrets(text).length > 0) addSecret(s, name === 'SKILL.md' ? `Skill "${path.basename(path.dirname(file))}"` : name, file);
      // A byte order mark at the start of a file is normal.
      if (HIDDEN_TEXT.test(text.replace(/^\uFEFF/, ''))) {
        add('high', 'hidden-text', `${name} contains invisible characters that can hide instructions from you`, 'Open the file in an editor that shows invisible characters, and remove them.', file);
      }
      if (/[\\/]hooks[\\/][^\\/]+$/.test(file)) checkCommand(`Hook script ${name}`, text, file);
    });

  let textFiles = 0;
  const seenDirs = new Set<string>();
  const checkTextDir = (s: ActiveScope, dir: string | undefined): void => {
    if (!dir || !fs.existsSync(dir)) return;
    // Skills are usually linked from one place into every client.
    const real = foldPath(fs.realpathSync(dir));
    if (seenDirs.has(real)) return;
    seenDirs.add(real);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const st = fs.statSync(full, { throwIfNoEntry: false });
      if (st?.isDirectory()) checkTextDir(s, full);
      if (!st?.isFile() || !TEXT_FILE.test(entry.name)) continue;
      textFiles += 1;
      if (textFiles > MAX_TEXT_FILES || st.size > MAX_TEXT_BYTES) unreadable.push(`${full}: skipped because ${st.size > MAX_TEXT_BYTES ? 'it is too large' : 'there are too many files'}`);
      else checkText(s, full);
    }
  };

  for (const s of scopes) {
    const root = s === 'global' ? globalRoot : workspaceRoot;
    if (isInitialized(root)) {
      inspect(path.join(root, 'mcp.json'), () => {
        for (const [id, def] of Object.entries(loadMcpRegistry(root).servers)) checkServer(s, null, id, def, path.join(root, 'mcp.json'));
      });
      for (const dir of ['hooks', 'skills', 'subagents']) checkTextDir(s, path.join(root, dir));
    }
    checkText(s, s === 'global' ? path.join(root, 'AGENTS.md') : paths.canonical.workspaceAgentsMd);

    for (const { id } of ALL_ADAPTERS) {
      const files: Record<string, string | undefined> = { ...paths[id][s] };
      const json = (file: string | undefined, look: (doc: JsonObject, file: string) => void): void => {
        if (file) inspect(file, (text) => look(parseJsonObject(text, file), file));
      };
      const serverKey = id === 'opencode' ? 'mcp' : id === 'copilot' ? 'servers' : 'mcpServers';
      json(files.mcp, (doc, file) => checkServers(s, id, doc[serverKey], file));
      json(files.config, (doc, file) => checkServers(s, id, doc[serverKey], file));
      if (files.pluginDir) json(path.join(files.pluginDir, 'mcp_config.json'), (doc, file) => checkServers(s, id, doc[serverKey], file));
      json(files.hooks, checkHooks);
      if (id === 'claude-code') {
        json(files.settings, (doc, file) => checkClaudeSettings(s, doc, file));
        json(files.settings?.replace(/\.json$/, '.local.json'), (doc, file) => checkClaudeSettings(s, doc, file));
      } else {
        json(files.settings, (doc, file) => checkServers(s, id, doc[serverKey], file));
      }
      const { configToml } = files;
      if (configToml) inspect(configToml, (text) => checkCodexConfig(s, parseToml(text, configToml), configToml));
      if (files.rules) checkText(s, files.rules);
      checkTextDir(s, files.skills);
      checkTextDir(s, files.agents);
    }
  }

  const sorted = [...findings.values()].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.rule.localeCompare(b.rule));
  const high = sorted.filter((f) => f.severity === 'high').length;
  if (!quiet) {
    for (const f of sorted) {
      console.log(`${f.severity.toUpperCase().padEnd(6)} ${f.title}`);
      for (const file of f.files) console.log(`       ${file}`);
      console.log(`       Fix: ${f.fix}\n`);
    }
    for (const u of unreadable) console.log(`NOT CHECKED: ${u}`);
    const count = (severity: Severity): number => sorted.filter((f) => f.severity === severity).length;
    console.log(
      sorted.length === 0
        ? `Nothing found in ${checked.size} file(s). This looks for common mistakes; it does not prove that a setup is safe.`
        : `${sorted.length} finding(s) in ${checked.size} file(s): ${SEVERITIES.map((v) => `${count(v)} ${v}`).join(', ')}. Values are never shown.`
    );
  }
  return { findings: sorted, filesChecked: checked.size, unreadable, exitCode: high > 0 ? 1 : 0 };
}
