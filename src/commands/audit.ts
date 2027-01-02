/**
 * `onesetup audit` — reads your Onesetup canonical folders (`~/.agents/` and `<repo>/.agents/`) and
 * every supported AI coding client's config files to warn you about accidentally leaked secrets
 * (tokens, passwords, API keys) and risky settings (such as unencrypted HTTP MCP servers, shell
 * auto-approval, or invisible characters that can hide instructions).
 *
 * Safety rules:
 * - Strictly read-only: this command never changes any file on disk.
 * - Secret values are never printed to the screen or returned in findings; only the rule, file path,
 *   and suggested fix are shown.
 * - Text scanning caps at `MAX_TEXT_FILES` (3000) and `MAX_TEXT_BYTES` (512 KiB) so huge folders
 *   cannot stall the check.
 *
 * @example
 * ```ts
 * const result = runAudit({ scope: 'workspace', workspace: '/path/to/repo' });
 * // Returns { findings: [...], filesChecked: 12, unreadable: [], exitCode: 0 | 1 }
 * ```
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALL_ADAPTERS } from '../adapters/index.js';
import { filterInstructionsForClient, lintRenderedRules } from '../core/best-practices.js';
import { isInitialized, loadMcpRegistry, skillsFolder } from '../core/canonical.js';
import { parseFrontmatter } from '../core/frontmatter.js';
import { errorMessage, isDirectory, isSameLocation, statOrNull } from '../core/fs-utils.js';
import { git, isGitIgnored } from '../core/git.js';
import { isObject, parseJsonObject, type JsonObject } from '../core/jsonc.js';
import { importMcpEntry, isRemoteServer } from '../core/mcp.js';
import { foldPath } from '../core/names.js';
import { getClientPaths, getScopedRulesDir } from '../core/paths.js';
import { PROFILE_FILES, PROFILE_IDS } from '../core/profile.js';
import { findKnownSecrets } from '../core/redact.js';
import { getTomlServers, parseToml } from '../core/toml.js';
import { readYamlSection } from '../core/yaml.js';
import type { ActiveScope, AuditFinding, AuditOptions, AuditResult, ClientId, McpServerDef, Severity } from '../types.js';

/** Severity order from most urgent (`high`) to informational (`low`). */
const SEVERITIES: Severity[] = ['high', 'medium', 'low'];

/** Shell commands that fetch content from the network (used to spot download-and-execute patterns). */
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

/** Environment variable, header, or flag names that usually hold a secret. */
const SECRET_NAME = /(?:token|secret|passw(?:or)?d|api[_-]?key|authorization|credential|private[_-]?key|access[_-]?key)/i;
/** Template placeholders and dummy strings that should not trigger secret warnings (for example `${API_KEY}` or `changeme`). */
const PLACEHOLDER = /\$\{?[A-Za-z_(]|%\w+%|\{(?:env|file|input):|^<.*>$|your|xxx|changeme|example|placeholder|redacted/i;

/** Characters a person does not see but an agent reads: reversed text, invisible tags, and runs of zero-width marks. */
const HIDDEN_TEXT = /[\u202A-\u202E\u2066-\u2069]|(?<!\u{1F3F4}[\u{E0020}-\u{E007F}]*)[\u{E0000}-\u{E007F}]|[\u200B-\u200D\u2060]{3,}/u;

/** Maximum number of skill/hook/rule text files read in a single audit run. */
const MAX_TEXT_FILES = 3000;
/** Maximum size (512 KiB) of a single text file before the audit skips it. */
const MAX_TEXT_BYTES = 512 * 1024;
/** File extensions inspected by the text scanner for secrets, hidden characters, and hook commands. */
const TEXT_FILE = /\.(?:md|mdc|txt|json|jsonc|toml|ya?ml|js|mjs|cjs|ts|py|sh|bash|ps1|cmd|bat|env)$/i;

/**
 * Decide whether a named setting or header value looks like a real hardcoded credential rather
 * than a placeholder, file path, or URL.
 *
 * @param name - The key, header, or CLI flag name (for example `GITHUB_TOKEN` or `--api-key`).
 * @param value - The configured value to check.
 * @returns `true` if `value` matches a known secret prefix or pairs a sensitive `name` with a non-placeholder value.
 */
function isLiteralSecret(name: string, value: string): boolean {
  // Strip auth schemes so a header like "Bearer ${TOKEN}" is recognized as a placeholder, not a raw secret.
  const bare = value.replace(/^(?:Bearer|Basic|token)\s+/i, '');
  if (PLACEHOLDER.test(bare)) return false;
  if (findKnownSecrets(bare).length > 0) return true;
  return SECRET_NAME.test(name) && bare.length >= 8 && !/\s/.test(bare) && !/^(?:https?:|[./~]|[A-Za-z]:[\\/])/.test(bare);
}

/**
 * Check whether a hostname points to the local machine (where plain HTTP is acceptable).
 *
 * @param host - Hostname parsed from a server URL.
 * @returns `true` for localhost, loopback IPs, `host.docker.internal`, or `*.localhost`.
 */
function isLocalHost(host: string): boolean {
  return /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|host\.docker\.internal)$/i.test(host) || host.endsWith('.localhost');
}

/**
 * Return the package specifier a runner such as `npx`, `bunx`, `uvx`, `pnpm dlx`, `yarn dlx`, or
 * `pipx run` will download when no version or commit is pinned.
 *
 * For example: `unpinnedPackage('npx', ['-y', '@modelcontextprotocol/server-github'])` returns
 * `'@modelcontextprotocol/server-github'`, whereas `'...@1.2.3'` returns `null`.
 *
 * @param command - Executable name or path (for example `npx` or `cmd.exe`).
 * @param args - Command-line arguments passed to the runner.
 * @returns The unpinned package name, or `null` if the command is not a package runner, runs a local path, or pins a version.
 */
function unpinnedPackage(command: string, args: string[]): string | null {
  // Normalize Windows extensions so "npx.cmd" and "npx" follow the same rules on every OS.
  const name = path.win32.basename(command).replace(/\.(?:cmd|exe|bat)$/i, '').toLowerCase();
  let rest = args;
  // Windows configs often wrap runners in "cmd /c npx ..."; unwrap it to inspect the real runner.
  if (name === 'cmd' && /^\/c$/i.test(args[0] ?? '')) return unpinnedPackage(args[1] ?? '', args.slice(2));
  if ((name === 'pnpm' || name === 'yarn') && args[0] === 'dlx') rest = args.slice(1);
  else if (name === 'pipx' && args[0] === 'run') rest = args.slice(1);
  else if (!['npx', 'bunx', 'uvx'].includes(name)) return null;
  const from = rest.findIndex((a) => a === '--from' || a === '--package' || a === '-p');
  const spec = from >= 0 ? rest[from + 1] : rest.find((a) => !a.startsWith('-'));
  if (!spec || /^[./~]|^[A-Za-z]:[\\/]/.test(spec)) return null;
  // Require a version tag (@1.2.3 / ==1.2.3) or full commit hash (#abc1234); scoped packages start with "@" so look for ".@".
  return /.@v?\d|[=~]=\d|#[0-9a-f]{7,}$/i.test(spec) ? null : spec;
}

/**
 * Look for leaked credentials and unsafe settings in every file Onesetup knows about.
 * Reads only; secret values are never printed or returned.
 *
 * @param options - Optional audit scope (`'global'`, `'workspace'`, or `'all'`), workspace path, and output settings.
 * @returns Sorted findings, count of unique files inspected, any unreadable/skipped files, and exit code (`1` if any `'high'` finding exists, else `0`).
 *
 * @example
 * ```ts
 * const { findings, exitCode } = runAudit({ scope: 'all', quiet: true });
 * ```
 */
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
  // When run from the home folder, skip the workspace pass so we do not scan ~/.agents twice.
  const isHome = isSameLocation(workspace, home);
  const scopes = (['global', 'workspace'] satisfies ActiveScope[]).filter((s) => (scope === 'all' || scope === s) && !(s === 'workspace' && isHome));

  const findings = new Map<string, AuditFinding>();
  const checked = new Set<string>();
  const unreadable: string[] = [];
  const isRepo = git(workspace, 'rev-parse', '--git-dir') !== '';

  /** Record a finding, merging duplicate file paths and keeping the highest severity seen for that rule+title. */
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
    if (checked.has(foldPath(file)) || !statOrNull(file)?.isFile()) return;
    checked.add(foldPath(file));
    try {
      look(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      unreadable.push(`${file}: ${errorMessage(err)}`);
    }
  };

  /** Flag shell commands that download remote scripts directly into an interpreter or run encoded PowerShell. */
  const checkCommand = (what: string, command: string, file: string): void => {
    if (REMOTE_CODE.test(command)) {
      add('high', 'remote-code', `${what} downloads code and runs it, or runs an encoded script`, 'Download the script, read it, and run the local copy instead.', file);
    }
  };

  /** Inspect one MCP server definition (remote URL/headers or local command/args/env) for security risks. */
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

  /** Normalize and check every entry in a client's MCP server map. */
  const checkServers = (s: ActiveScope, client: ClientId, entries: unknown, file: string): void => {
    if (!isObject(entries)) return;
    for (const [id, raw] of Object.entries(entries)) {
      const def = importMcpEntry(client, raw);
      if (def) checkServer(s, client, id, def, file);
    }
  };

  /** Every `command`, `bash`, or `powershell` entry in a hooks section, whatever shape the client uses. */
  const checkHooks = (value: unknown, file: string): void => {
    if (Array.isArray(value)) value.forEach((v) => checkHooks(v, file));
    if (!isObject(value)) return;
    for (const [key, v] of Object.entries(value)) {
      if ((key !== 'command' && key !== 'bash' && key !== 'powershell') || typeof v !== 'string') {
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

  /** Check Claude Code settings for bypassed approvals, unrestricted shell rules, plain-text secrets, or redirected API URLs. */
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

  /** Check Codex `config.toml` for MCP servers, hooks, and disabled sandboxing/approvals. */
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

  /** Scan a markdown, rule, skill, or hook script file for raw secrets, invisible characters, unsafe commands, and oversized skill descriptions. */
  const checkText = (s: ActiveScope, file: string): void =>
    inspect(file, (text) => {
      const name = path.basename(file);
      if (findKnownSecrets(text).length > 0) addSecret(s, name === 'SKILL.md' ? `Skill "${path.basename(path.dirname(file))}"` : name, file);
      // A byte order mark at the start of a file is normal.
      if (HIDDEN_TEXT.test(text.replace(/^\uFEFF/, ''))) {
        add('high', 'hidden-text', `${name} contains invisible characters that can hide instructions from you`, 'Open the file in an editor that shows invisible characters, and remove them.', file);
      }
      if (name === 'SKILL.md') {
        const desc = parseFrontmatter(text).meta.description;
        if (typeof desc === 'string' && desc.length > 1024) {
          add(
            'low',
            'skill-description-length',
            `Skill "${path.basename(path.dirname(file))}" has a description over 1,024 characters`,
            'Shorten the frontmatter description and move detailed instructions into the skill body.',
            file
          );
        }
      }
      if (/[\\/]hooks[\\/][^\\/]+$/.test(file)) checkCommand(`Hook script ${name}`, text, file);
    });

  /** Check a canonical instructions/profile file for invalid or unclosed conditional directives. */
  const checkDirectives = (file: string): void => {
    if (!statOrNull(file)?.isFile()) return;
    try {
      const name = path.basename(file);
      if (filterInstructionsForClient(fs.readFileSync(file, 'utf8'), 'claude-code').warnings.length > 0) {
        add(
          'low',
          'invalid-directive',
          `${name} has an invalid or unclosed onesetup conditional block`,
          'Close every <!-- onesetup:only ... --> or <!-- onesetup:exclude ... --> block and check client IDs.',
          file
        );
      }
    } catch (err) {
      unreadable.push(`${file}: ${errorMessage(err)}`);
    }
  };

  /** Run client-specific best-practice checks (persona overrides and rule size limits) against one rule file. */
  const checkClientRule = (client: ClientId, file: string | undefined): void => {
    if (!file || !statOrNull(file)?.isFile()) return;
    try {
      const text = fs.readFileSync(file, 'utf8');
      for (const finding of lintRenderedRules({ clientId: client, text })) {
        add(finding.severity, finding.rule, finding.title, finding.fix, file);
      }
    } catch (err) {
      unreadable.push(`${file}: ${errorMessage(err)}`);
    }
  };

  let textFiles = 0;
  const seenDirs = new Set<string>();
  /** Recursively scan a skills, hooks, or agents directory while skipping symlinked duplicates and giant folders. */
  const checkTextDir = (s: ActiveScope, dir: string | undefined): void => {
    if (!dir || !fs.existsSync(dir)) return;
    if (!isDirectory(dir)) {
      unreadable.push(`${dir}: skipped because it is a file, not a folder`);
      return;
    }
    // Skills are usually linked from one place into every client.
    const real = foldPath(fs.realpathSync(dir));
    if (seenDirs.has(real)) return;
    seenDirs.add(real);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const st = statOrNull(full);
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
      for (const dir of ['hooks', 'rules', 'skills', 'subagents', 'memory']) checkTextDir(s, dir === 'skills' ? skillsFolder(root) : path.join(root, dir));
      if (s === 'global') {
        for (const id of PROFILE_IDS) {
          const profileFile = path.join(root, PROFILE_FILES[id]);
          checkText(s, profileFile);
          checkDirectives(profileFile);
        }
      }
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
        const upper = entry.name.toUpperCase();
        if (upper === 'AGENTS.MD' || upper === 'README.MD') continue;
        if (s === 'global' && PROFILE_IDS.some((id) => PROFILE_FILES[id].toUpperCase() === upper)) continue;
        const customFile = path.join(root, entry.name);
        checkText(s, customFile);
        checkDirectives(customFile);
      }
    }
    const agentsFile = s === 'global' ? path.join(root, 'AGENTS.md') : paths.canonical.workspaceAgentsMd;
    checkText(s, agentsFile);
    checkDirectives(agentsFile);

    for (const { id } of ALL_ADAPTERS) {
      const files: Record<string, string | undefined> = { ...paths[id][s] };
      const json = (file: string | undefined, look: (doc: JsonObject, file: string) => void): void => {
        if (file) inspect(file, (text) => look(parseJsonObject(text, file), file));
      };
      const serverKey = id === 'opencode' ? 'mcp' : id === 'copilot' && s === 'workspace' ? 'servers' : 'mcpServers';
      json(files.mcp, (doc, file) => checkServers(s, id, doc[serverKey], file));
      if (id === 'hermes' && files.config) {
        inspect(files.config, (text) => checkServers(s, id, readYamlSection(text, files.config!, ['mcp_servers']), files.config!));
      } else if (id === 'openclaw') {
        json(files.config, (doc, file) => checkServers(s, id, isObject(doc.mcp) ? doc.mcp.servers : undefined, file));
      } else {
        json(files.config, (doc, file) => checkServers(s, id, doc[serverKey], file));
      }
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
      if (files.rules) {
        checkText(s, files.rules);
        if (!isSameLocation(files.rules, paths.canonical.workspaceAgentsMd)) checkClientRule(id, files.rules);
      }
      const scopedRulesDir = getScopedRulesDir(paths, id, s, platform);
      if (scopedRulesDir && isDirectory(scopedRulesDir)) {
        for (const entry of fs.readdirSync(scopedRulesDir, { withFileTypes: true })) {
          if (entry.isFile() && /\.(?:md|mdc)$/i.test(entry.name)) {
            const full = path.join(scopedRulesDir, entry.name);
            checkText(s, full);
            if (!files.rules || !isSameLocation(full, files.rules)) checkClientRule(id, full);
          }
        }
      }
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
