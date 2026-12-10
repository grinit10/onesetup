# `braid` Architecture & Canonical Schemas

## Directory Layouts

### Global Canonical Root (`~/.agents/`)
```text
~/.agents/
├── AGENTS.md                  # Global instructions & safety guardrails
├── braid.config.json          # Enabled global client adapters & ignored skill dirs
├── mcp.json                   # Global MCP server registry (stdio + http)
├── hooks.manifest.json        # Global lifecycle hook declarations
├── hooks/
│   ├── guard-dangerous-git.mjs
│   └── session-memory-inject.mjs
├── subagents/
│   ├── code-reviewer.md
│   └── architecture-auditor.md
├── skills/
│   └── agent-handoff/
│       └── SKILL.md
├── memory/
│   ├── MEMORY.md              # Durable machine-wide preferences
│   ├── active-context.md      # Cross-project scratchpad injected on SessionStart
│   └── handoffs/              # Archived completed handoffs
├── .state/                    # Managed ID tracking (managed-global.json)
└── .backups/                  # Timestamped pre-mutation backups
```

### Workspace Canonical Root (`<repo>/`)
```text
<repo>/
├── AGENTS.md                  # Canonical repo instructions (committed)
└── .agents/
    ├── braid.config.json      # Enabled workspace clients (committed)
    ├── mcp.json               # Team-shareable repo MCP servers (committed)
    ├── hooks.manifest.json    # Repo lifecycle hook declarations (committed)
    ├── hooks/                 # Portable Node hooks (committed)
    ├── subagents/             # Repo-specific subagents (committed)
    ├── skills/                # Repo-specific skills (committed)
    ├── memory/
    │   ├── DECISIONS.md       # Architectural decision log (committed)
    │   └── local/             # Gitignored personal session state
    │       ├── HANDOFF.md
    │       └── SESSION_LOG.md
    ├── .state/                # Gitignored managed ID tracking
    └── .backups/              # Gitignored local backups
```

---

## Configuration Schemas

### `braid.config.json`
```json
{
  "version": 1,
  "clients": ["antigravity", "claude-code", "claude-desktop", "codex"],
  "ignoreSkillDirs": ["experimental-wip"]
}
```
- `clients`: Explicit list of `ClientId` adapters to sync. Omit or set `null` to auto-detect in global scope or use `['antigravity', 'claude-code', 'codex']` in workspace scope.
- `ignoreSkillDirs`: Extra folder names to skip alongside defaults (`.system`, `hatch-pet`, `.trash`, `synced`, `.DS_Store`).

### `mcp.json`
```json
{
  "version": 1,
  "servers": {
    "github-mcp": {
      "enabled": true,
      "transport": "stdio",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": {
        "GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_TOKEN}"
      },
      "targets": ["antigravity", "claude-code", "claude-desktop", "codex"]
    },
    "remote-docs": {
      "enabled": true,
      "transport": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": {
        "Authorization": "Bearer ${DOCS_TOKEN}"
      }
    }
  }
}
```
- `enabled`: Set `false` to temporarily disable and remove the server from all clients on next `braid sync`.
- `targets`: Optional `ClientId[]` allowlist; omit to include all clients that support the transport (`claude-desktop` automatically skips `http` entries with a warning).

### `hooks.manifest.json`
```json
{
  "version": 1,
  "hooks": [
    {
      "id": "braid-git-guardrails",
      "enabled": true,
      "event": "PreToolUse",
      "toolCategory": "shell",
      "script": "hooks/guard-dangerous-git.mjs",
      "timeout": 10
    },
    {
      "id": "braid-session-memory",
      "enabled": true,
      "event": "SessionStart",
      "script": "hooks/session-memory-inject.mjs",
      "timeout": 10
    }
  ]
}
```
- `toolCategory: "shell"` automatically maps to `"run_command"` in Antigravity and `"Bash"` in Claude Code & Codex.

### `subagents/<name>.md`
```markdown
---
name: code-reviewer
description: Reviews code changes for correctness, edge cases, and security issues.
readonly: true
---

Instructions for the subagent...
```
- `readonly: true` restricts compiled tool lists (`view_file, run_command, search_web, send_message` in Antigravity; `Read, Grep, Glob, Bash` in Claude Code). Set `readonly: false` to grant write/edit tools.
