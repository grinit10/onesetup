# `braid` (`agent-braid`)

> **One `.agents/` root, woven into every AI coding tool.**  
> Strict TypeScript, zero-runtime-dependency CLI and library that keeps rules, skills, MCP servers, lifecycle hooks, subagents, and cross-agent handoff memory in sync across **Antigravity**, **Claude Code**, **Claude Desktop**, **Codex CLI & Desktop**, **Cursor**, **Windsurf**, **GitHub Copilot**, **Gemini CLI**, and **OpenCode**.

---

## Why `braid`?

Every AI coding assistant maintains its own conventions for rules (`GEMINI.md`, `CLAUDE.md`, `.cursor/rules/agents.mdc`, `copilot-instructions.md`), MCP configuration (`mcp_config.json`, `~/.claude.json`, `.vscode/mcp.json`, `config.toml`, `opencode.json`), skills folders, hooks, and subagents. Switching between tools means duplicating files, drifting out of sync, and losing session context.

`braid` gives you **one canonical `.agents/` directory** (both machine-wide in `~/.agents/` and per-repo in `<repo>/.agents/` + `AGENTS.md`) and deterministically compiles or links it into each client's native format — **without clobbering** your existing settings, permissions, plugins, or built-in runtime servers.

```mermaid
flowchart LR
  subgraph Canonical["Canonical Source (~/.agents/ &lt;repo&gt;/.agents/)"]
    R["AGENTS.md"]
    S["skills/&lt;name&gt;/"]
    M["mcp.json"]
    H["hooks.manifest.json + hooks/*.mjs"]
    A["subagents/*.md"]
    MEM["memory/ (MEMORY, DECISIONS, HANDOFF)"]
  end

  R --> AGY["Antigravity"]
  R --> CC["Claude Code"]
  R --> CX["Codex CLI &amp; Desktop"]
  R --> CUR["Cursor / Windsurf / Copilot / Gemini CLI / OpenCode"]

  S --> AGY & CC & CX & CUR
  M --> AGY & CC & CD["Claude Desktop"] & CX & CUR
  H --> AGY & CC & CX
  A --> AGY & CC & CX
  MEM --> H
```

---

## Quickstart

Requires Node.js `>=20`. No runtime dependencies are installed on end-user machines:

```bash
# 1. Inspect which AI clients are installed on this machine
npx agent-braid detect

# 2. Initialize canonical ~/.agents/ and import existing skills & MCPs
npx agent-braid init --scope global --import

# 3. Initialize the current repository's .agents/ + AGENTS.md
npx agent-braid init --scope workspace

# 4. Sync everything (or preview with --dry-run / verify with --check)
npx agent-braid sync --scope all

# 5. Validate JSON/TOML configs, symlinks/junctions, and preserved native keys
npx agent-braid doctor
```

Or install globally:

```bash
npm install -g agent-braid
braid sync --scope all
```

---

## Client Capability Matrix

| Client | Rules | Skills | MCP Servers | Hooks | Subagents | Scope |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Antigravity** | `GEMINI.md` / `AGENTS.md` | Junction / Symlink | `mcp_config.json` / Plugin | `hooks.json` | Plugin `agents/*.md` | Global + Workspace |
| **Claude Code** | `CLAUDE.md` (`@AGENTS.md`) | Junction / Symlink | `~/.claude.json` / `.mcp.json` | `settings.json` | `agents/*.md` | Global + Workspace |
| **Claude Desktop** | — | — | `claude_desktop_config.json` | — | — | Global |
| **Codex CLI & Desktop** | `AGENTS.md` | Junction / Symlink | `config.toml` (surgical) | `hooks.json` | `agents/*.toml` | Global + Workspace |
| **Cursor** | `.cursor/rules/agents.mdc` | Junction / Symlink | `.cursor/mcp.json` | — | — | Global + Workspace |
| **Windsurf** | `.windsurf/rules/agents.md` | — | `mcp_config.json` | — | — | Global + Workspace |
| **GitHub Copilot** | `.github/copilot-instructions.md` | Junction / Symlink | `.vscode/mcp.json` | — | — | Global + Workspace |
| **Gemini CLI** | `GEMINI.md` | — | `~/.gemini/settings.json` | — | — | Global + Workspace* |
| **OpenCode** | `AGENTS.md` | Junction / Symlink | `opencode.json` | — | — | Global + Workspace |

*\*`gemini-cli` workspace `GEMINI.md` is generated when `gemini-cli` is explicitly enabled in `--clients` or `.agents/braid.config.json`.*

---

## Safety Guarantees

1. **Lazy Timestamped Backups**: Before mutating any existing config file or replacing a duplicate skill directory with a link, `braid` snapshots the original to `~/.agents/.backups/<timestamp>/` (or `.agents/.backups/<timestamp>/`). No empty backup directories are created on no-op or `--check`/`--dry-run` runs.
2. **Non-Destructive Merging**:
   - **Codex**: Preserves `[mcp_servers.node_repl]`, `[desktop]`, `[plugins.*]`, `[projects.*]`, `.system` skills, and disabled skill entries.
   - **Claude Desktop**: Auto-detects Windows MSIX (`%LOCALAPPDATA%\Claude-Data\claude_*\claude_desktop_config.json`), macOS, and Linux paths while preserving `preferences`, `coworkUserFilesPath`, and session grants.
   - **Claude Code**: Preserves `permissions`, `enabledPlugins`, `projects`, and any custom user hooks.
   - **Semantic JSON Diffing**: Compares the managed JSON slice via `deepEqual` before writing, so runtime whitespace or timestamp edits made by a client never trigger false drift.
3. **Scoped Pruning via `.state`**: Only IDs tracked in `.agents/.state/managed-<scope>.json` (and symlinks pointing inside `.agents/skills/`) are ever pruned when disabled or removed.
4. **Portable Node Hooks**: Built-in `.mjs` hook scripts run directly under `node` on Windows, macOS, and Linux with no bash/WSL dependency.

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `braid init` | Scaffold canonical `~/.agents/` and/or `<repo>/.agents/`. Add `--import` to migrate existing skills & MCPs, `--clients all\|auto\|<list>`, `--force` to overwrite templates. |
| `braid sync` | Sync canonical config into selected clients (`--scope global\|workspace\|all`, `--clients ...`, `--workspace <dir>`, `--dry-run`, `--check`). |
| `braid check` | Alias for `braid sync --check`. Exits `1` on drift (ideal for CI or `package.json` checks). |
| `braid doctor` | Validate canonical files, JSON/TOML syntax, directory links, and preserved native keys. |
| `braid detect` | List all 9 supported clients, installation detection status, and resolved paths on this OS. |
| `braid handoff <subcmd>` | `status`, `init`, or `archive --slug <name>` for `.agents/memory/local/HANDOFF.md`. |

---

## Programmatic TypeScript API

`agent-braid` ships full `.d.ts` declarations (`dist/index.d.ts`) and zero runtime dependencies:

```ts
import { runDetect, runInit, runSync, runDoctor, type SyncResult } from 'agent-braid';

const detected = runDetect({ quiet: true });
runInit({ scope: 'workspace', clientsArg: 'antigravity,claude-code,codex', workspace: '/path/to/repo' });

const result: SyncResult = runSync({ scope: 'all', workspace: '/path/to/repo', check: true });
if (!result.inSync) {
  console.error('Drift detected:', result.changes);
  process.exit(1);
}
```

---

## Deep-Dive Documentation

- **[Braid Desktop (Electron UI)](./docs/desktop.md)** — Cross-platform GUI app (`desktop/`), security model, development, and native installers.
- **[How `braid` Works](./docs/how-it-works.md)** — Execution lifecycle, adapter resolution, semantic JSON diffing, NTFS junctions vs symlinks, surgical TOML patching, and authoring custom adapters.
- **[Architecture & Canonical Schemas](./docs/architecture.md)** — Exact JSON/Markdown schemas and directory layouts for global and workspace scopes.
- **[Client Adapters & Paths](./docs/clients.md)** — Every path on Windows, macOS, and Linux plus side-by-side compiled output examples for all 9 clients.
- **[Cross-Agent Hook Contract](./docs/hooks.md)** — Stdin/stdout/exit-code wire formats for Antigravity, Claude Code, and Codex, plus custom guardrail examples.
- **[Cross-Agent Handoff & Memory](./docs/handoff.md)** — SessionStart memory injection and seamless context handoffs across tools.
- **[Troubleshooting](./docs/troubleshooting.md)** — Fixes for common Windows/macOS/Linux, MSIX, Codex hook trust, and CI issues.

## License

[MIT](./LICENSE)
