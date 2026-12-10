# `braid` (`agent-braid`)

> **One `.agents/` root, woven into every AI coding tool.**  
> Zero-dependency CLI that keeps rules, skills, MCP servers, lifecycle hooks, subagents, and cross-agent handoff memory in sync across **Antigravity**, **Claude Code**, **Claude Desktop**, **Codex CLI & Desktop**, **Cursor**, **Windsurf**, **GitHub Copilot**, **Gemini CLI**, and **OpenCode**.

---

## Why `braid`?

Every AI coding assistant keeps its own rules file, MCP config, skills directory, hooks format, and subagent schema. Switching from **Antigravity** to **Claude Code** to **Codex** or **Cursor** means duplicating config files, losing session context, and drifting out of sync.

`braid` gives you **one canonical `.agents/` directory** (both machine-wide in `~/.agents/` and per-repo in `<repo>/.agents/` + `AGENTS.md`) and deterministically weaves it into each tool's native format — **without clobbering** your existing settings, permissions, plugins, or built-in runtime servers.

```text
   Canonical Source (~/.agents/ & <repo>/.agents/)
   ├── AGENTS.md              ──▶ Rules (.gemini/GEMINI.md, CLAUDE.md, .cursor/rules, copilot-instructions.md)
   ├── skills/<name>/         ──▶ Junctions / Symlinks (Claude, Codex, Antigravity, Cursor, Copilot, OpenCode)
   ├── mcp.json               ──▶ MCP Configs (JSON + surgical Codex config.toml + VS Code / OpenCode)
   ├── hooks.manifest.json    ──▶ Portable Node hooks (Antigravity protojson + Claude/Codex exit-code contract)
   ├── subagents/<name>.md    ──▶ Native subagents (Antigravity plugins, Claude .md, Codex .toml)
   └── memory/                ──▶ Shared cross-agent handoff & SessionStart injection
```

---

## Quickstart

Require Node.js `>=20`. No install needed:

```bash
# 1. Inspect which AI clients are installed on this machine
npx agent-braid detect

# 2. Initialize canonical ~/.agents/ and import existing skills & MCPs
npx agent-braid init --scope global --import

# 3. Initialize the current repository's .agents/ + AGENTS.md
npx agent-braid init --scope workspace

# 4. Sync everything (or pass --dry-run / --check)
npx agent-braid sync --scope all

# 5. Verify config health, symlinks/junctions, and preserved native keys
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
| **Antigravity** | `GEMINI.md` / `AGENTS.md` | Junction/Symlink | `mcp_config.json` / Plugin | `hooks.json` | Plugin `agents/*.md` | Global + Workspace |
| **Claude Code** | `CLAUDE.md` (`@AGENTS.md`) | Junction/Symlink | `~/.claude.json` / `.mcp.json` | `settings.json` | `agents/*.md` | Global + Workspace |
| **Claude Desktop** | — | — | `claude_desktop_config.json` | — | — | Global |
| **Codex CLI & Desktop** | `AGENTS.md` | Junction/Symlink | `config.toml` (surgical) | `hooks.json` | `agents/*.toml` | Global + Workspace |
| **Cursor** | `.cursor/rules/agents.mdc` | Junction/Symlink | `.cursor/mcp.json` | — | — | Global + Workspace |
| **Windsurf** | `.windsurf/rules/agents.md` | — | `mcp_config.json` | — | — | Global + Workspace |
| **GitHub Copilot** | `.github/copilot-instructions.md` | Junction/Symlink | `.vscode/mcp.json` | — | — | Global + Workspace |
| **Gemini CLI** | `GEMINI.md` | — | `~/.gemini/settings.json` | — | — | Global + Workspace* |
| **OpenCode** | `AGENTS.md` | Junction/Symlink | `opencode.json` | — | — | Global + Workspace |

*\*`gemini-cli` workspace `GEMINI.md` is generated when `gemini-cli` is explicitly enabled in `--clients` or `braid.config.json`.*

See [docs/clients.md](./docs/clients.md) for exact file paths across Windows, macOS, and Linux.

---

## Safety Guarantees

- **Automatic backups**: Before mutating any existing config file or replacing a duplicate skill directory with a link, `braid` snapshots the original to `~/.agents/.backups/<timestamp>/` (or `.agents/.backups/`).
- **Non-destructive merging**:
  - Preserves Codex `[mcp_servers.node_repl]`, `[desktop]`, `[plugins.*]`, `[projects.*]`, `.system` skills, and disabled skill flags.
  - Preserves Claude Desktop `preferences`, `coworkUserFilesPath`, and session grants.
  - Preserves Claude Code `permissions`, `enabledPlugins`, and existing custom hooks.
  - Uses semantic JSON comparison so client runtime formatting changes never trigger false drift.
- **Zero-dependency portable hooks**: Built-in Node `.mjs` hooks run identically on Windows, macOS, and Linux without bash/WSL assumptions.

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `braid init` | Scaffold canonical `~/.agents/` and/or repo `.agents/`. Add `--import` to migrate existing skills & MCPs, `--clients all\|auto\|<list>`. |
| `braid sync` | Sync canonical config into selected clients (`--scope global\|workspace\|all`, `--clients ...`, `--dry-run`, `--check`). |
| `braid check` | Alias for `braid sync --check`. Exits `1` on drift (ideal for CI or `package.json` checks). |
| `braid doctor` | Validate canonical files, JSON/TOML syntax, directory links, and preserved native keys. |
| `braid detect` | List all 9 supported clients, detection status, and resolved paths on this OS. |
| `braid handoff <subcmd>` | `status`, `init`, or `archive --slug <name>` for `.agents/memory/local/HANDOFF.md`. |

---

## Documentation

- [Architecture & Canonical Schema](./docs/architecture.md)
- [Client Path Reference (Win / macOS / Linux)](./docs/clients.md)
- [Cross-Agent Hook Contract](./docs/hooks.md)
- [Cross-Agent Handoff & Memory Protocol](./docs/handoff.md)

## License

[MIT](./LICENSE)
