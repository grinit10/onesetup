# Project Agent Instructions

Canonical repository instructions synced across AI coding clients via `braid` (`agent-braid`).

## Repository Conventions
- Edit `AGENTS.md` and `.agents/*`, never generated client shims (`CLAUDE.md`, `.cursor/rules/agents.mdc`, `.windsurf/rules/agents.md`, `.github/copilot-instructions.md`, `.codex/hooks.json`, `.agents/hooks.json`).
- Run `braid sync --scope workspace` (and `braid check --scope workspace`) after updating `.agents/` or `AGENTS.md`.

## Safety & Secrets
- Never commit `.env*` files, API keys, tokens, or `.agents/memory/local/`.
- Verify changes by running the repository's own typecheck, lint, and test suites before concluding.

## Cross-Agent Memory & Handoff
- **Durable team decisions**: `.agents/memory/DECISIONS.md` (committed).
- **Active local handoff**: `.agents/memory/local/HANDOFF.md` (gitignored, auto-injected on `SessionStart`).
- Follow the `agent-handoff` skill when handing work between agents.
