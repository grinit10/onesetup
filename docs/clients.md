# Supported Clients & Path Reference

## Cross-Platform Path Matrix

| Client (`id`) | Scope | Rules | Skills | MCP / Settings | Hooks & Subagents |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`antigravity`** | Global | `~/.gemini/GEMINI.md` | `~/.gemini/config/skills/` | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/hooks.json`<br>`~/.gemini/config/plugins/braid-agents/agents/*.md` |
| | Workspace | `AGENTS.md` (native) | `.agents/skills/` (native) | `.agents/plugins/braid-workspace/mcp_config.json` | `.agents/hooks.json`<br>`.agents/plugins/braid-workspace/agents/*.md` |
| **`claude-code`** | Global | `~/.claude/CLAUDE.md` | `~/.claude/skills/` | `~/.claude.json` (`mcpServers`) | `~/.claude/settings.json` (`hooks`)<br>`~/.claude/agents/*.md` |
| | Workspace | `CLAUDE.md` (`@AGENTS.md`) | `.claude/skills/` | `.mcp.json` (`mcpServers`) | `.claude/settings.json` (`hooks`)<br>`.claude/agents/*.md` |
| **`claude-desktop`** | Global | — | — | **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`<br>**Linux**: `~/.config/Claude/claude_desktop_config.json`<br>**Windows**: `%LOCALAPPDATA%\Claude-Data\claude_*\claude_desktop_config.json` (fallback `%APPDATA%\Claude\claude_desktop_config.json`) | — |
| **`codex`** | Global | `~/.codex/AGENTS.md` | `~/.codex/skills/` | `~/.codex/config.toml` (`[mcp_servers.<id>]`) | `~/.codex/hooks.json`<br>`~/.codex/agents/*.toml` |
| | Workspace | `AGENTS.md` (native) | `.agents/skills/` (native) | `.codex/config.toml` | `.codex/hooks.json`<br>`.codex/agents/*.toml` |
| **`cursor`** | Global | — | `~/.cursor/skills/` | `~/.cursor/mcp.json` (`mcpServers`) | — |
| | Workspace | `.cursor/rules/agents.mdc` | `.cursor/skills/` | `.cursor/mcp.json` (`mcpServers`) | — |
| **`windsurf`** | Global | — | — | `~/.codeium/windsurf/mcp_config.json` (`mcpServers`) | — |
| | Workspace | `.windsurf/rules/agents.md` | — | — | — |
| **`copilot`** | Global | — | `~/.copilot/skills/` | — | — |
| | Workspace | `.github/copilot-instructions.md` | `.github/skills/` | `.vscode/mcp.json` (`servers`) | — |
| **`gemini-cli`** | Global | `~/.gemini/GEMINI.md` | — | `~/.gemini/settings.json` (`mcpServers`) | — |
| | Workspace | `GEMINI.md` | — | — | — |
| **`opencode`** | Global | — | `~/.config/opencode/skills/` | `~/.config/opencode/opencode.json` (`mcp`) | — |
| | Workspace | `AGENTS.md` (native) | — | `opencode.json` (`mcp`) | — |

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
`braid` generates each client's exact schema:
- **VS Code / Copilot (`.vscode/mcp.json`)**: uses `"servers"` with `"type": "http" | "stdio"`.
- **OpenCode (`opencode.json`)**: uses `"mcp"` with `"type": "remote"` (`url`) or `"type": "local"` (`command: ["uvx", "mcp-server-git"]`, `enabled: true`).
- **Codex (`config.toml`)**: renders `[mcp_servers.git]` (`command = 'uvx'`, `args = ['mcp-server-git']`) and `[mcp_servers.docs]` (`url = 'https://mcp.example.com/mcp'`) inside `# >>> BEGIN BRAID MANAGED MCP >>>`.
- **Claude Desktop (`claude_desktop_config.json`)**: writes `git` under `mcpServers` and warns/skips `docs` (because Claude Desktop desktop config expects `stdio` entries).

### Subagent Translation
From `.agents/subagents/code-reviewer.md`:
- **Antigravity**: `.agents/plugins/braid-workspace/agents/code-reviewer.md` with `subagent: true`, `inheritMcp: true`, and `tools: [view_file, run_command, search_web, send_message]`.
- **Claude Code**: `.claude/agents/code-reviewer.md` with `tools: Read, Grep, Glob, Bash`.
- **Codex**: `.codex/agents/code-reviewer.toml` with `name`, `description`, and multiline `developer_instructions = """..."""`.
