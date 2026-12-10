# How `braid` Works Under the Hood

This guide explains the full execution pipeline of `braid` (`src/`), from reading your canonical `.agents/` directory to safely mutating heterogeneous client configurations across Windows, macOS, and Linux.

---

## 1. End-to-End Execution Lifecycle

When you run `braid sync` (or `braid check`), `src/commands/sync.ts` runs an explicit, deterministic pipeline for each requested scope (`global` and/or `workspace`):

```mermaid
sequenceDiagram
  autonumber
  participant CLI as CLI (src/cli.ts)
  participant Detect as detectInstalledClients()
  participant Canon as loadCanonicalRoot()
  participant State as .state/managed-*.json
  participant Adapter as ClientAdapter[]
  participant IO as TextWriter + BackupManager

  CLI->>Detect: Scan OS markers for 9 clients
  CLI->>Canon: Load AGENTS.md, braid.config.json, skills/, mcp.json, hooks.manifest.json, subagents/
  CLI->>State: Load previously managed IDs (mcp, hooks, agents)
  CLI->>CLI: Compute allManaged = union(prevState, current)
  loop For each selected adapter
    CLI->>Adapter: syncGlobal(ctx) / syncWorkspace(ctx)
    Adapter->>IO: writeText / writeJsonSection / syncSkillsDirectory
    IO->>IO: Semantic diff (skip if unchanged)
    alt check=false & dryRun=false & changed=true
      IO->>IO: Lazy backup original to .agents/.backups/<stamp>/
      IO->>IO: Write target file / create junction or symlink
    end
  end
  CLI->>State: Persist current managed IDs
```

---

## 2. Canonical Loading & Frontmatter Parsing

`loadCanonicalRoot()` in `src/core/canonical.ts` reads a canonical `.agents/` root into a strongly typed `CanonicalRootData` object:

1. **Rules (`AGENTS.md`)**:
   - In global scope (`~/.agents/`), reads `~/.agents/AGENTS.md`.
   - In workspace scope (`<repo>/.agents/`), looks for `<repo>/AGENTS.md` (at the repository root so Antigravity, Codex, and OpenCode pick it up natively).
   - Line endings are normalized to `\n` before compiling client shims so cross-OS checkouts never produce CRLF noise.
2. **Skills (`skills/<name>/SKILL.md`)**:
   - Scans one level deep under `skills/`.
   - **Safety filter**: Ignores non-skill runtime folders (`.system`, `hatch-pet`, `.trash`, `synced`, `.DS_Store`, plus any user entries in `braid.config.json` `ignoreSkillDirs`) and **only accepts directories containing `SKILL.md`**.
3. **Subagents (`subagents/*.md`)**:
   - `parseFrontmatter()` (`src/core/frontmatter.ts`) extracts YAML frontmatter (`name`, `description`, `readonly`, including folded `>-` and literal `|` multiline blocks) and separates the Markdown instruction body.
4. **MCP (`mcp.json`) & Hooks (`hooks.manifest.json`)**:
   - Parsed as typed `McpRegistry` and `HooksManifest` objects.

---

## 3. Client Detection & Adapter Resolution Precedence

`detectInstalledClients()` (`src/core/detect.ts`) checks filesystem markers via `getClientPaths()` (`src/core/paths.ts`) — using `path.win32` when `platform === 'win32'` and `path.posix` otherwise.

`resolveSelectedAdapters()` (`src/adapters/index.ts`) resolves which adapters run in strict precedence order:

```mermaid
flowchart TD
  Start["CLI / API call"] --> Arg{"--clients flag?"}
  Arg -- "'all'" --> All["All 9 adapters"]
  Arg -- "'auto'" --> Scope1{"scope?"}
  Arg -- "'id1,id2,...'" --> Explicit["Explicit list"]
  Arg -- "omitted" --> Cfg{"braid.config.json has clients?"}
  Cfg -- "yes" --> CfgList["Use config.clients"]
  Cfg -- "no" --> Scope1
  Scope1 -- "workspace" --> DefWs["antigravity, claude-code, codex"]
  Scope1 -- "global" --> Installed{"Any detected clients?"}
  Installed -- "yes" --> DetList["Installed clients only"]
  Installed -- "no" --> Fallback["antigravity, claude-code, claude-desktop, codex"]
```

Why does `workspace` default to `['antigravity', 'claude-code', 'codex']` instead of all 9 clients? Because committing `.cursor/`, `.windsurf/`, `.vscode/mcp.json`, and `GEMINI.md` into a team repository should be opt-in (`braid init --scope workspace --clients all` or adding them to `.agents/braid.config.json`).

---

## 4. Lazy Backups & Semantic JSON Diffing

Every file write goes through `createTextWriter()` and `createBackupManager()` in `src/core/fs-utils.ts`:

- **Lazy backup directory creation**: `backupBaseDir` (`~/.agents/.backups/<YYYYMMDD-HHMMSS>/`) is NOT created on disk unless a file is actually about to be modified or replaced. Each file is backed up at most once per run (`backedUp` `Set`).
- **Semantic JSON slice comparison (`writeJsonSection`)**:
  Tools like Claude Code (`~/.claude.json`) and Claude Desktop (`claude_desktop_config.json`) rewrite their own config files during normal usage (sometimes omitting trailing newlines or reordering unrelated cache keys). If `braid` compared raw file text, `braid check` would report false drift after you ran `claude`.
  Instead, `writeJsonSection()` compares **only the managed key** (e.g., `mcpServers`, `hooks`, `servers`, or `mcp`) using recursive `deepEqual(existingObj[sectionKey], nextSectionVal)`. If the managed slice is semantically identical, `braid` leaves the file untouched.

---

## 5. Cross-Platform Skill Linking & Safe Pruning

`syncSkillsDirectory()` (`src/core/fs-utils.ts`) links each canonical skill directory into each client's skills folder:

- **Windows (`win32`)**: Creates NTFS **directory junctions** (`fs.symlinkSync(srcDir, linkPath, 'junction')`). Unlike POSIX symlinks on Windows, NTFS junctions work **without Administrator privileges or Developer Mode**.
- **macOS & Linux (`darwin`, `linux`)**: Creates standard directory symlinks (`'dir'`).
- **Replacing pre-existing real directories**: If a target already has a real folder with the same skill name (common when migrating existing setups), `braid` backs up the folder to `.backups/<stamp>/<client>-skills/<name>` before replacing it with a link.
- **Prefix-guarded stale-link pruning**: When you delete a skill from `~/.agents/skills/`, `braid` only unlinks symlinks in client folders if **both** hold:
  1. `lstat.isSymbolicLink()` is true (real directories are never deleted), AND
  2. `readlinkSync()` resolves inside `canonicalSkillsDir` (symlinks installed by other package managers or plugins are never touched).

---

## 6. Surgical Codex `config.toml` Patching

Codex stores both user/runtime configuration (`model`, `[desktop]`, `[plugins.*]`, `[projects.*]`, built-in `[mcp_servers.node_repl]`) and user MCP servers in a single `~/.codex/config.toml` file.

`updateCodexConfigToml()` (`src/core/toml.ts`) performs a surgical three-step update:
1. Removes any existing `# >>> BEGIN BRAID MANAGED MCP >>> ... # <<< END BRAID MANAGED MCP <<<` fenced block (and legacy `AGENT-SYNC` blocks).
2. Scans line-by-line for standalone `[mcp_servers.<id>]` and `[mcp_servers.<id>.env]` headers where `<id>` is in `allManagedIds`, stripping only those sections until the next `[section]` header. Unmanaged tables like `[mcp_servers.node_repl]` are left 100% intact.
3. Appends the freshly rendered fenced block using TOML single-quoted literal strings (`'...'`) when safe so Windows backslashes (e.g., `'C:\Users\...\index.js'`) never break TOML escape parsing.

---

## 7. Non-Destructive Pruning via `.state`

Suppose you disable or delete an MCP server or subagent in `.agents/`:
- Without state tracking, an adapter wouldn't know whether an entry in `claude_desktop_config.json` or `.claude/agents/` was originally created by `braid` or manually added by the user.
- `braid` records every managed ID in `.agents/.state/managed-<scope>.json` (`{ mcp: [...], hooks: [...], agents: [...] }`).
- On the next sync, each adapter computes `allManaged = union(prevState, current)`, deletes only keys in `allManaged`, and writes the currently active entries. Manual user entries outside `allManaged` survive untouched.

---

## 8. Extending `braid` with a Custom Adapter

Every adapter in `src/adapters/` implements `ClientAdapter` (`src/types.ts`):

```ts
import type { ClientAdapter, SyncContext } from '../types.js';
import { readJsonSafe } from '../core/fs-utils.js';
import { buildStandardMcpMap, mergeManagedMap, writeMergedJsonSection } from './_helpers.js';

export const exampleAdapter: ClientAdapter = {
  id: 'cursor', // registered ClientId in src/types.ts
  label: 'Example Client',
  capabilities: {
    rules: true,
    skills: false,
    mcp: true,
    hooks: false,
    subagents: false,
    global: true,
    workspace: true,
  },
  syncGlobal(ctx: SyncContext): void {
    const existing = readJsonSafe<{ mcpServers?: Record<string, unknown> }>('/path/to/mcp.json', {}) || {};
    const nextServers = mergeManagedMap(
      existing.mcpServers,
      ctx.allManagedMcp,
      buildStandardMcpMap(ctx.canonical.mcpRegistry, this.id, { warnings: ctx.warnings })
    );
    writeMergedJsonSection({
      io: ctx.io,
      targetPath: '/path/to/mcp.json',
      existingObj: existing,
      sectionKey: 'mcpServers',
      nextSection: nextServers,
      label: 'Example global MCP',
    });
  },
  syncWorkspace(ctx: SyncContext): void {
    if (ctx.canonical.rulesContent) {
      ctx.io.writeText('/repo/.example/rules.md', `${ctx.canonical.rulesContent}\n`, 'Example rules');
    }
  },
};
```
