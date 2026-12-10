# `braid` Architecture

## Canonical Source of Truth
`braid` separates **authoring** (canonical `.agents/` + `AGENTS.md`) from **targets** (client-specific files).

### Global (`~/.agents/`)
- `AGENTS.md` — Global engineering rules and environment conventions.
- `braid.config.json` — Selected client adapters and defaults (`clients`, `ignoreSkillDirs`).
- `mcp.json` — Global MCP server registry (`command`/`args`/`env` for `stdio`, or `url`/`headers` for `http`).
- `hooks.manifest.json` + `hooks/*.mjs` — Lifecycle hook declarations and portable Node scripts.
- `subagents/*.md` — Markdown subagent specs with YAML frontmatter (`name`, `description`, `readonly`).
- `skills/<name>/SKILL.md` — Canonical skills linked into each client's skills folder.
- `memory/` — Durable `MEMORY.md`, `active-context.md`, and `handoffs/` archive.
- `.state/` — Tracks managed IDs so `braid` only removes entries it created.
- `.backups/` — Timestamped snapshots created automatically before overwriting or replacing targets.

### Workspace (`<repo>/.agents/` + `<repo>/AGENTS.md`)
- `AGENTS.md` — Repo architecture, commands, and guardrails.
- `.agents/braid.config.json` — Repo client selection (defaults to `antigravity`, `claude-code`, `codex` unless overridden).
- `.agents/mcp.json`, `.agents/hooks.manifest.json`, `.agents/subagents/`, `.agents/skills/` — Team-shareable repo customizations.
- `.agents/memory/DECISIONS.md` — Committed architectural decision log.
- `.agents/memory/local/` — Gitignored local session handoffs (`HANDOFF.md`, `SESSION_LOG.md`).

## State Tracking & Idempotency
- Every adapter removes **only** IDs present in `union(previousManagedIds, currentManagedIds)` before writing active entries.
- JSON merges compare the managed slice semantically (`deepEqual`) before writing, so whitespace or runtime keys added by a client never trigger false drift on `braid check`.
- Codex `config.toml` strips legacy managed `[mcp_servers.<id>]` tables and renders a fenced `# >>> BEGIN BRAID MANAGED MCP >>> ... # <<< END BRAID MANAGED MCP <<<` block, leaving unmanaged tables (`node_repl`, `desktop`, `plugins`, `projects`) untouched.
