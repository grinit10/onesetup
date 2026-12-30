# The `.agents/` folder

This page describes the files you edit. Onesetup reads them and writes each client's own format; see the [client reference](./clients.md) for the results.

## Directory Layouts

### Global Canonical Root (`~/.agents/`)
```text
~/.agents/
├── AGENTS.md                  # Global instructions & safety guardrails
├── onesetup.config.json       # Enabled global client adapters & ignored skill dirs
├── mcp.json                   # Global MCP server registry
├── hooks.manifest.json        # Global lifecycle hook declarations
├── hooks/
│   ├── guard-dangerous-git.mjs
│   └── session-memory-inject.mjs
├── subagents/
│   ├── code-reviewer.md
│   └── architecture-auditor.md
├── commands/                  # Slash commands, one prompt per file
│   └── review.md
├── permissions.json           # Allow / ask / deny rules
├── skills-lock.json           # Where `onesetup skills add` found each skill
├── skills/
│   └── agent-handoff/
│       └── SKILL.md
├── memory/
│   ├── MEMORY.md              # Durable machine-wide preferences
│   ├── active-context.md      # Cross-project scratchpad injected on SessionStart
│   └── handoffs/              # Archived completed handoffs
├── .state/                    # Managed ID tracking (managed-global.json)
└── .backups/                  # One folder per run, used by `onesetup restore`
```

### Workspace Canonical Root (`<repo>/`)
```text
<repo>/
├── AGENTS.md                  # Canonical repo instructions (committed)
└── .agents/
    ├── onesetup.config.json   # Enabled workspace clients (committed)
    ├── mcp.json               # Team-shareable repo MCP servers (committed)
    ├── hooks.manifest.json    # Repo lifecycle hook declarations (committed)
    ├── hooks/                 # Portable Node hooks (committed)
    ├── subagents/             # Repo-specific subagents (committed)
    ├── commands/              # Repo slash commands (committed)
    ├── rules/                 # Modular scoped rules compiled per client (committed)
    ├── permissions.json       # Repo permission rules (committed)
    ├── skills/                # Repo-specific skills (committed)
    ├── memory/
    │   ├── DECISIONS.md       # Architectural decision log (committed)
    │   └── local/             # Gitignored personal session state
    │       ├── HANDOFF.md
    │       └── SESSION_LOG.md
    ├── .state/                # What Onesetup wrote, so it can clean up after itself (committed)
    └── .backups/              # Gitignored local backups
```

---

## Configuration Schemas

### `onesetup.config.json`
```json
{
  "version": 1,
  "clients": ["antigravity", "claude-code", "claude-desktop", "codex"],
  "ignoreSkillDirs": ["experimental-wip"]
}
```
- `clients`: Explicit list of `ClientId` adapters to sync. Omit or set `null` to auto-detect in global scope or use `['antigravity', 'claude-code', 'codex']` in workspace scope.
- `ignoreSkillDirs`: Extra folder names to skip alongside defaults (`.system`, `hatch-pet`, `.trash`, `synced`, `.DS_Store`).
- `profile.instructions`: Default list of global profile parts (`soul`, `identity`, `user`, `tools`, `memory`, plus any custom `~/.agents/<name>.md` doc IDs) appended to single-file instruction clients.
- `profile.perClient`: Optional per-client override map (for example `{ "antigravity": ["user", "tools"] }`) controlling exactly which profile parts each client receives.
- `profile.sanitizePersona`: Defaults to `true`. Automatically strips foreign agent identity sentences across all persona-sensitive coding tools while preserving shared tone, style, and job guidance (Hermes and OpenClaw are never stripped).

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
- `enabled`: Set to `false` to remove the server from all clients on the next sync while keeping its definition.
- `transport`: `stdio` (the default), `http` for Streamable HTTP, or `sse` for the older HTTP+SSE transport. A client that does not support the transport is skipped with a warning.
- `targets`: Clients that should get this server. Omit it to include every client.
- `native`: Settings that only one client understands. They are copied as they are into that client's entry and nowhere else:

```json
{
  "command": "uvx",
  "args": ["mcp-server-git"],
  "native": {
    "codex": { "startup_timeout_sec": 60 }
  }
}
```

`onesetup init --import` fills in `native` for you. Settings you add directly in a client's entry are preserved too.

Values such as `${GITHUB_TOKEN}` are copied unchanged. Whether they are expanded, and with which syntax, depends on the client. Do not commit real tokens in a repository's `mcp.json`.

### `hooks.manifest.json`
```json
{
  "version": 1,
  "hooks": [
    {
      "id": "onesetup-git-guardrails",
      "enabled": true,
      "event": "PreToolUse",
      "toolCategory": "shell",
      "script": "hooks/guard-dangerous-git.mjs",
      "timeout": 10
    },
    {
      "id": "onesetup-session-memory",
      "enabled": true,
      "event": "SessionStart",
      "script": "hooks/session-memory-inject.mjs",
      "timeout": 10
    }
  ]
}
```
- `script`: Path relative to `.agents/`. Only letters, digits, spaces, and `_ - . @ /` are allowed.
- `event`: `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, or `Stop`.
- `targets`: optional list of clients that get the hook. Defaults to all of them.
- `toolCategory: "shell"` selects each client's shell tool. For any other tool, set `matcher` to the client's own pattern.

See [Hooks](./hooks.md) for how each client runs them.

### `commands/<name>.md`
```markdown
---
description: Review the staged changes
argument-hint: "[focus area]"
---

Review the staged changes, paying attention to $ARGUMENTS.
```
- The file name is the command name, so this is `/review`. It must be a plain file name.
- `description` is shown in the command picker. Without it, the first line of the prompt is used.
- `$ARGUMENTS` stands for whatever follows the command. Gemini CLI receives it as `{{args}}`.
- `argument-hint` is written for Claude Code only, because the other agents do not read it.
- Where it goes: Claude Code `commands/`, Cursor `commands/`, OpenCode `commands/` (`.opencode/commands/` in a repository), Codex `prompts/` (your home folder only), Copilot `.github/prompts/<name>.prompt.md` (repository only), and Gemini CLI `commands/<name>.toml`.

### `permissions.json`
```json
{
  "version": 1,
  "allow": ["Bash(npm test:*)", "Read(./src/**)"],
  "ask": ["Edit(./package.json)"],
  "deny": ["Read(./.env)", "Bash(rm:*)"]
}
```
- Rules use Claude Code's syntax: `Bash`, `Read`, `Edit`, or `WebFetch`, optionally with a command prefix or a path in brackets. Any other tool name, or the same rule in two lists, stops the sync with an error that names the file.
- Claude Code gets the rules as written, in `permissions.allow`, `ask`, and `deny` of `settings.json`.
- Cursor's CLI settings (`~/.cursor/cli-config.json`, or `.cursor/cli.json` in a repository) have no "ask" list and use `Shell(...)`, `Read(...)`, `Write(...)`, and `WebFetch(...)`. `Edit` becomes `Write`. Cursor can only match the first word of a shell command, so `Bash(git push:*)` cannot be allowed on its own: that allow is left out, and Cursor asks. A deny such as `Bash(git push:*)` is widened to every `git` command, because being stopped too often is safer than not at all. Sync prints a warning for every rule it left out or widened.
- Only rules Onesetup added are ever removed. A rule you already had stays yours, even if you later add and remove it here.
- Other agents are not synced yet. OpenCode's permission format is changing, and Codex uses a different rule language.

### `subagents/<name>.md`
```markdown
---
name: code-reviewer
description: Reviews code changes for correctness, edge cases, and security issues.
readonly: true
---

Instructions for the subagent...
```
- `name` must be a plain file name, because it becomes one in each client.
- `readonly: true` leaves out the file editing tools in Antigravity and Claude Code, and sets `readonly` in Cursor. Antigravity and Claude Code subagents keep the shell tool, so this is guidance for the agent and not a security boundary. Onesetup does not apply it in Codex.
