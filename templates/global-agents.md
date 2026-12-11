# Global Agent Instructions

Canonical machine-wide instructions managed from `~/.agents/AGENTS.md` via Onesetup.

## Safety & Guardrails
- **Do not run destructive git operations** (a hook blocks the common forms): `git push --force` / `-f`, `git reset --hard`, `git clean -f`, `git branch -D`, `git checkout -- .` / `git checkout .`, `git restore .`.
- **Secrets**: Never print, log, or commit API keys, tokens, `.env` values, or credentials into repositories or agent configs.
- **Preserve native client state**: Edit canonical files under `~/.agents/` (global) or `.agents/` + `AGENTS.md` (repo) and run `onesetup sync`, rather than editing generated client shims directly.

## Unified Agent Layer Conventions
- **Global canonical root**: `~/.agents/`
  - `AGENTS.md` — global instructions
  - `mcp.json` — global MCP server registry
  - `hooks.manifest.json` + `hooks/` — portable cross-agent lifecycle guardrails & context hooks
  - `subagents/` — shared specialized subagent definitions
  - `skills/` — canonical shared skills (junction/symlink-linked across clients)
  - `memory/` — durable machine-wide notes (`MEMORY.md`), active context, and archived handoffs
- **Workspace canonical root**: `<repo>/.agents/` + `<repo>/AGENTS.md`

## Shared Memory & Cross-Agent Handoff Protocol
- Check `~/.agents/memory/MEMORY.md` for durable user preferences when relevant.
- In repositories with `.agents/memory/local/HANDOFF.md`, read it alongside `.agents/memory/DECISIONS.md` and `git status -sb` before continuing prior work.
- Before switching between agents, follow the `agent-handoff` skill (or run `onesetup handoff init`) to write a concise structured handoff to `.agents/memory/local/HANDOFF.md`.
