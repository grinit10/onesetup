# Supported Clients & Paths

| Client | Global Paths | Workspace Paths |
| :--- | :--- | :--- |
| **Antigravity** (`antigravity`) | `~/.gemini/GEMINI.md`, `~/.gemini/config/skills/`, `~/.gemini/config/mcp_config.json`, `~/.gemini/config/hooks.json`, `~/.gemini/config/plugins/braid-agents/` | `AGENTS.md`, `.agents/skills/`, `.agents/hooks.json`, `.agents/plugins/braid-workspace/` |
| **Claude Code** (`claude-code`) | `~/.claude/CLAUDE.md`, `~/.claude/skills/`, `~/.claude.json` (`mcpServers`), `~/.claude/settings.json` (`hooks`), `~/.claude/agents/` | `CLAUDE.md` (`@AGENTS.md`), `.claude/skills/`, `.mcp.json`, `.claude/settings.json`, `.claude/agents/` |
| **Claude Desktop** (`claude-desktop`) | **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`<br>**Linux**: `~/.config/Claude/claude_desktop_config.json`<br>**Windows**: `%LOCALAPPDATA%\Claude-Data\claude_*\claude_desktop_config.json` (fallback `%APPDATA%\Claude\claude_desktop_config.json`) | — |
| **Codex CLI & Desktop** (`codex`) | `~/.codex/AGENTS.md`, `~/.codex/skills/`, `~/.codex/config.toml`, `~/.codex/hooks.json`, `~/.codex/agents/*.toml` | `AGENTS.md`, `.codex/config.toml`, `.codex/hooks.json`, `.codex/agents/*.toml` |
| **Cursor** (`cursor`) | `~/.cursor/skills/`, `~/.cursor/mcp.json` | `.cursor/rules/agents.mdc`, `.cursor/skills/`, `.cursor/mcp.json` |
| **Windsurf** (`windsurf`) | `~/.codeium/windsurf/mcp_config.json` | `.windsurf/rules/agents.md` |
| **GitHub Copilot** (`copilot`) | `~/.copilot/skills/` | `.github/copilot-instructions.md`, `.github/skills/`, `.vscode/mcp.json` (`servers`) |
| **Gemini CLI** (`gemini-cli`) | `~/.gemini/GEMINI.md`, `~/.gemini/settings.json` (`mcpServers`) | `GEMINI.md` (when `gemini-cli` is explicitly enabled) |
| **OpenCode** (`opencode`) | `~/.config/opencode/opencode.json` (`mcp`), `~/.config/opencode/skills/` | `AGENTS.md`, `opencode.json` (`mcp`) |
