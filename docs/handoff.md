# Cross-Agent Handoff & Shared Memory

Use `braid handoff` + the `agent-handoff` skill so any agent can pick up a task without repeating discovery.

## Files
- `.agents/memory/DECISIONS.md` — Committed team architectural decisions.
- `.agents/memory/local/HANDOFF.md` — Gitignored local work-in-progress handoff (injected automatically by `SessionStart` hooks when populated).
- `.agents/memory/local/SESSION_LOG.md` — Gitignored append-only local session summaries.
- `~/.agents/memory/MEMORY.md` — Machine-wide developer preferences.
- `~/.agents/memory/active-context.md` — Cross-project active notes.
- `~/.agents/memory/handoffs/` — Archived completed handoffs.

## Workflow
```bash
# Inspect current handoff & git state
braid handoff status

# Scaffold a fresh handoff template pre-filled with branch & recent commits
braid handoff init

# Archive and reset local HANDOFF.md when a milestone ships
braid handoff archive --slug auth-refactor
```
