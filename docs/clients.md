# Client reference

These are the files Onesetup reads and writes for each client. "—" means Onesetup does not sync it yet. It does not mean the client lacks the feature.

Clients change their formats. If one no longer matches this page, please open a "Client format change" issue with a link to the client's documentation.

## Cross-Platform Path Matrix

| Client (`id`) | Scope | Rules | Skills | MCP / Settings | Hooks & Subagents |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`antigravity`** | Global | `~/.gemini/GEMINI.md` | `~/.gemini/config/skills/` | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/hooks.json`<br>`~/.gemini/config/plugins/onesetup-agents/agents/*.md` |
| | Workspace | `AGENTS.md` (native) | `.agents/skills/` (native) | `.agents/plugins/onesetup-workspace/mcp_config.json` | `.agents/hooks.json`<br>`.agents/plugins/onesetup-workspace/agents/*.md` |
| **`claude-code`** | Global | `~/.claude/CLAUDE.md` | `~/.claude/skills/` | `~/.claude.json` (`mcpServers`) | `~/.claude/settings.json` (`hooks`)<br>`~/.claude/agents/*.md` |
| | Workspace | `CLAUDE.md` (`@AGENTS.md`) | `.claude/skills/` | `.mcp.json` (`mcpServers`) | `.claude/settings.json` (`hooks`)<br>`.claude/agents/*.md` |
| **`claude-desktop`** | Global | — | — | **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`<br>**Linux**: `~/.config/Claude/claude_desktop_config.json`<br>**Windows**: `%LOCALAPPDATA%\Claude-Data\claude_*\claude_desktop_config.json` (fallback `%APPDATA%\Claude\claude_desktop_config.json`) | — |
| **`codex`** | Global | `~/.codex/AGENTS.md` | `~/.codex/skills/` | `~/.codex/config.toml` (`[mcp_servers.<id>]`) | `~/.codex/hooks.json`<br>`~/.codex/agents/*.toml` |
| | Workspace | `AGENTS.md` (native) | `.agents/skills/` (native) | `.codex/config.toml` | `.codex/hooks.json`<br>`.codex/agents/*.toml` |
| **`cursor`** | Global | — | `~/.cursor/skills/` | `~/.cursor/mcp.json` (`mcpServers`) | `~/.cursor/hooks.json`<br>`~/.cursor/agents/*.md` |
| | Workspace | `.cursor/rules/agents.mdc` | `.cursor/skills/` | `.cursor/mcp.json` (`mcpServers`) | `.cursor/hooks.json`<br>`.cursor/agents/*.md` |
| **`windsurf`** (legacy) | Global | — | — | `~/.codeium/windsurf/mcp_config.json` (`mcpServers`) | — |
| | Workspace | `.windsurf/rules/agents.md` | — | — | — |
| **`devin`** | Global | **macOS/Linux**: `~/.config/devin/AGENTS.md`<br>**Windows**: `%APPDATA%\devin\AGENTS.md` | `~/.agents/skills/` (native) | `mcp_config.json` in the same folder (`mcpServers`) | — |
| | Workspace | `AGENTS.md` (native) | `.agents/skills/` (native) | `.devin/mcp_config.json` (`mcpServers`) | — |
| **`copilot`** | Global | `~/.copilot/copilot-instructions.md` | `~/.copilot/skills/` | `~/.copilot/mcp-config.json` (`mcpServers`) | `~/.copilot/hooks/onesetup.json`<br>`~/.copilot/agents/*.agent.md` |
| | Workspace | `.github/copilot-instructions.md` | `.github/skills/` | `.vscode/mcp.json` (`servers`) | `.github/hooks/onesetup.json`<br>`.github/agents/*.agent.md` |
| **`gemini-cli`** (legacy) | Global | `~/.gemini/GEMINI.md` | — | `~/.gemini/settings.json` (`mcpServers`) | — |
| | Workspace | `GEMINI.md` | — | — | — |
| **`opencode`** | Global | — | `~/.config/opencode/skills/` | `~/.config/opencode/opencode.json` (`mcp`) | — |
| | Workspace | `AGENTS.md` (native) | — | `opencode.json` (`mcp`) | — |
| **`hermes`** | Global | `SOUL.md` under the Hermes home | `skills/` under the Hermes home | Existing `config.yaml` (`mcp_servers`) | — |
| | Workspace | `AGENTS.md` (native) | `.agents/skills/` (native) | — | — |
| **`openclaw`** | Global | `AGENTS.md`, `SOUL.md`, `IDENTITY.md`, and `TOOLS.md` in the OpenClaw workspace | `~/.agents/skills/` (native with the default state directory), otherwise `skills/` under the state directory | `openclaw.json` (`mcp.servers`) | — |

Clients marked legacy still work for existing setups, but their vendors have moved most users to another product.

`windsurf` writes the files used before Windsurf's documentation moved to [Devin Desktop](https://docs.devin.ai/desktop/devin-local/customizations). That page still lists `.windsurf/rules/` as supported but does not mention `~/.codeium/windsurf/mcp_config.json`, so use `devin` on current versions. Devin also reads `~/.claude/CLAUDE.md`, so if you sync both clients globally it sees the same instructions twice.

On Linux, `$XDG_CONFIG_HOME` is used instead of `~/.config` when it is set. OpenCode's `opencode.jsonc` is used when it exists and `opencode.json` does not.

`CODEX_HOME` overrides the global Codex paths. `CLAUDE_CONFIG_DIR` overrides the Claude Code directory, including the location of `.claude.json` when set. Repository paths stay relative to the repository.

`COPILOT_HOME` overrides the global Copilot CLI directory (rules, skills, `mcp-config.json`, hooks, and `.agent.md` agents). Workspace MCP output targets VS Code (`.vscode/mcp.json`).

`gemini-cli` and `antigravity` share `~/.gemini/GEMINI.md` by default. With `GEMINI_CLI_HOME` set, Gemini CLI uses the `.gemini/` folder inside that directory. Antigravity continues to use its default location.

The Hermes home defaults to `~/.hermes` on macOS and Linux and `%LOCALAPPDATA%\hermes` for the native Windows install. `HERMES_HOME` overrides it. OpenClaw normally uses `~/.openclaw` and its `workspace/` subdirectory. OpenClaw profiles and path overrides can change these locations.

## Slash commands, scoped rules, and permissions

- **Slash commands** from `.agents/commands/` are synced to the agents below.
- **Scoped rules** from `.agents/rules/<name>.md` (`description`, `globs`, `alwaysApply`, `targets`, `excludeTargets`) are compiled into each supporting agent's native rule format.
- **Permissions** from `.agents/permissions.json` (`allow`, `ask`, `deny`, in Claude Code's syntax) are merged into Claude Code and Cursor CLI settings.

A blank means the agent is not synced for that yet. [How each is translated](./architecture.md#commandsnamemd)

| Client | Slash commands | Scoped rules (`.agents/rules/`) | Permissions |
| :--- | :--- | :--- | :--- |
| Claude Code | `commands/*.md` (global and repository) | `rules/*.md` (`paths` frontmatter when `globs` are set; global and repository) | `permissions` in `settings.json` |
| Cursor | `commands/*.md` (global and repository) | `.cursor/rules/*.mdc` (`description`, `globs`, `alwaysApply`; repository only) | `~/.cursor/cli-config.json`, or `.cursor/cli.json` in a repository (`CURSOR_CONFIG_DIR` and, on Linux, `XDG_CONFIG_HOME` move the global file) |
| Codex | `~/.codex/prompts/*.md` (global only) | — | — |
| OpenCode | `commands/*.md`, or `.opencode/commands/` in a repository | — | — |
| Copilot | `.github/prompts/*.prompt.md` (repository only) | `.github/instructions/*.instructions.md` (`applyTo`; repository only) | — |
| Windsurf | — | `.windsurf/rules/*.md` (`trigger`, `description`, `globs`; repository only) | — |
| Gemini CLI | `commands/*.toml`, or `.gemini/commands/` in a repository | — | — |

## Per-client best practices and upstream checks

- **Generic persona sanitization:** Foreign agent identity sentences (such as `"You are Hermes Agent..."` or `"Your name is OpenClaw."`) are automatically stripped across all 9 persona-sensitive coding tools for *any* instruction file while keeping shared tone, style, and job instructions intact. Hermes and OpenClaw keep their full persona text. Opt out with `"profile": { "sanitizePersona": false }` in `onesetup.config.json`.
- **Custom instruction docs:** Drop any `<name>.md` (such as `key-job.md`) into `~/.agents/` (global) or `<repo>/.agents/` (workspace) alongside `.agents/rules/*.md`. Single-file clients without a `rules/` directory receive matching non-glob rules inline automatically, and multi-file clients receive compiled scoped rule files.
- **Per-client profile overrides:** Use `profile.perClient` in `onesetup.config.json` to control exactly which built-in or custom docs each client receives.
- **Conditional blocks:** Wrap client-specific instructions in `<!-- onesetup:only claude-code,codex --> ... <!-- onesetup:end-only -->` or `<!-- onesetup:exclude antigravity --> ... <!-- onesetup:end-exclude -->`.
- **Target filtering:** Add `targets` or `excludeTargets` frontmatter arrays to `SKILL.md`, `subagents/*.md`, `commands/*.md`, or `rules/*.md`.
- **Compatibility linting:** `sync`, `rules-preview`, and `audit` warn about foreign agent identity overrides, Windsurf's 6,000-character rule limit (and 32,000-character advisory limit on other clients), malformed conditional blocks, and skill descriptions over 1,024 characters.
- **Upstream spec checks:** Run `npm run check:upstream:offline` to validate bundled `CLIENT_SPECS` metadata against adapters, or `npm run check:upstream` to check official documentation links and published schemas. A weekly GitHub Action (`.github/workflows/upstream-specs.yml`) runs this automatically.

## Context optimization

Global npm installs and **Install command** in the desktop app register
user-level context hooks for detected Claude Code, Codex, Cursor, Antigravity,
and GitHub Copilot installations. Codex users review and trust the hooks before they run.
[Context optimization setup and coverage](./context.md)

## How a repository's clients are chosen

`onesetup init --scope workspace` looks for files that belong to a client, such as `CLAUDE.md`, `.cursor/`, or `.codex/`, and selects those clients. If there are none it selects the clients installed on your machine, and if there are none of those either, Antigravity, Claude Code, and Codex. The choice is saved in `.agents/onesetup.config.json`, where you can change it. `--clients` overrides it.

---

## Side-by-Side Compiled Output Examples

### MCP Format Translation
From one canonical entry in `mcp.json`:
```json
{
  "docs": { "transport": "http", "url": "https://mcp.example.com/mcp" },
  "git": { "transport": "stdio", "command": "uvx", "args": ["mcp-server-git"] }
}
```
Onesetup writes these fields:

| Client | Local server | Streamable HTTP | Legacy SSE | Headers |
| :--- | :--- | :--- | :--- | :--- |
| Antigravity | `command`, `args`, `env` | `serverUrl` | skipped | `headers` |
| Claude Code | `type: "stdio"`, `command`, `args`, `env` | `type: "http"`, `url` | `type: "sse"`, `url` | `headers` |
| Claude Desktop | `command`, `args`, `env` | skipped | skipped | — |
| Codex | `command`, `args`, `env` | `url` | skipped | `http_headers` |
| Cursor | `command`, `args`, `env` | `url` | `url` | `headers` |
| Windsurf ¹ | `command`, `args`, `env` | `serverUrl` | `serverUrl` | `headers` |
| Devin | `command`, `args`, `env` | `transport: "http"`, `url` | `transport: "sse"`, `url` | `headers` |
| Copilot (VS Code) | `type: "stdio"`, `command`, `args`, `env` | `type: "http"`, `url` | `type: "sse"`, `url` | `headers` |
| Gemini CLI | `command`, `args`, `env` | `httpUrl` | `url` | `headers` |
| OpenCode | `type: "local"`, `command` (array), `environment`, `enabled` | `type: "remote"`, `url`, `enabled` | `type: "remote"`, `url`, `enabled` | `headers` |

"Skipped" servers are reported as a warning. ¹ Not confirmed against Windsurf's current documentation.

### Subagent Translation
From `.agents/subagents/code-reviewer.md`:
- **Antigravity**: `.agents/plugins/onesetup-workspace/agents/code-reviewer.md` with `subagent: true`, `inheritMcp: true`, and `tools: [view_file, run_command, search_web, send_message]`.
- **Claude Code**: `.claude/agents/code-reviewer.md` with `tools: Read, Grep, Glob, Bash`.
- **Codex**: `.codex/agents/code-reviewer.toml` with `name`, `description`, and multiline `developer_instructions = """..."""`.
- **Cursor**: `.cursor/agents/code-reviewer.md` with `name`, `description`, and `readonly`.
