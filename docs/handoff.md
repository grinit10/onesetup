# Cross-Agent Handoff & Shared Memory

`braid` solves context loss when switching mid-task between agents (e.g., planning in **Claude Code**, executing in **Antigravity**, or reviewing in **Codex Desktop**).

---

## Memory Layers

| File | Scope | Committed? | Purpose |
| :--- | :--- | :---: | :--- |
| `~/.agents/memory/MEMORY.md` | Global | No | Durable machine-wide preferences, OS/shell conventions, active projects. |
| `~/.agents/memory/active-context.md` | Global | No | Cross-repo notes injected into `SessionStart` when non-empty. |
| `~/.agents/memory/handoffs/*.md` | Global | No | Long-term archive created by `braid handoff archive`. |
| `.agents/memory/DECISIONS.md` | Workspace | **Yes** | Team-wide architectural and agentic decisions. |
| `.agents/memory/local/HANDOFF.md` | Workspace | No (gitignored) | Active work-in-progress handoff injected automatically on `SessionStart`. |
| `.agents/memory/local/SESSION_LOG.md` | Workspace | No (gitignored) | Append-only chronological log of agent sessions. |

---

## Recommended Handoff Workflow

### 1. Leaving an Agent
Scaffold a template pre-filled with your current git branch and recent commits:
```bash
braid handoff init
```
Fill in:
- **Goal**: 1–2 sentence objective
- **Completed**: Verified facts only (files changed, tests/builds run)
- **Remaining / Next Steps**: Ordered concrete actions
- **Key Files**: Exact paths
- **Open Risks / Blockers**: Any failing check or pending decision

### 2. Resuming in Another Agent
When you open the repo in Antigravity, Claude Code, or Codex:
- The `SessionStart` hook (`session-memory-inject.mjs`) automatically reads `.agents/memory/local/HANDOFF.md` (capped at 1,200 chars) and `~/.agents/memory/active-context.md` (capped at 600 chars) and injects them into the new session.
- The `agent-handoff` skill instructs the agent to also check `.agents/memory/DECISIONS.md` and run `git status -sb`.

### 3. Archiving When Done
```bash
braid handoff archive --slug auth-pkce
```
This copies `.agents/memory/local/HANDOFF.md` to `~/.agents/memory/handoffs/<YYYY-MM-DD>-auth-pkce.md` and resets the local `HANDOFF.md` back to an idle template so future sessions start clean.
