---
name: agent-handoff
description: >-
  Use this skill when saving session context before switching between Antigravity,
  Claude Code, Claude Desktop, Codex, Cursor, or other agents, or when resuming work
  started by another agent.
---

# Cross-Agent Handoff & Shared Memory

Use this protocol so any agent can pick up work cleanly without repeating discovery.

## When Resuming Work in a Repository

1. Check `.agents/memory/local/HANDOFF.md` (active local handoff, if present).
2. Check `.agents/memory/DECISIONS.md` (committed architectural decisions, if present).
3. Run `git status -sb` and `git log -n 5 --oneline` to verify current branch and working-tree state.
4. Check `~/.agents/memory/active-context.md` if working across multiple repositories.

## When Saving a Handoff Before Switching Agents

1. Ensure `.agents/memory/local/HANDOFF.md` exists (run `onesetup handoff init`, or `onesetup handoff capture` to start from the recorded session) or update `~/.agents/memory/active-context.md` if outside a repo.
2. Write a concise update covering:
   - **Timestamp & Last Agent**: ISO date/time and which agent wrote the note.
   - **Branch & Commit**: Current branch and HEAD short SHA.
   - **Goal**: 1-2 sentence objective.
   - **Completed**: Verified facts only (files changed, commands/tests that passed).
   - **Remaining / Next Steps**: Exact next actions in order.
   - **Key Files**: Exact paths relevant to the task.
   - **Open Risks / Blockers**: Any failing check, env requirement, or decision needed.
3. Append a 1-line summary entry to `.agents/memory/local/SESSION_LOG.md`.
4. Never include secrets, tokens, or `.env` values in any handoff or memory file.

5. Tell the user to run `onesetup switch <client>` in their own terminal. It opens the next agent on this note.

## Archiving Completed Handoffs

Run `onesetup handoff archive --slug <short-name>` to move the completed handoff into `~/.agents/memory/handoffs/` and reset `.agents/memory/local/HANDOFF.md`.
