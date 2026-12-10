# Changelog

All notable changes to `agent-braid` (`braid`) are documented in this file.

## [0.1.0] - 2026-12-10
### Added
- Strict TypeScript codebase (`src/**/*.ts`) compiling to `dist/` with `.d.ts` type declarations and zero runtime dependencies.
- CLI (`braid` / `agent-braid`) supporting `init`, `sync`, `check`, `doctor`, `detect`, and `handoff`.
- Canonical `.agents/` specification covering Rules (`AGENTS.md`), Skills, MCP Servers (`mcp.json`), Lifecycle Hooks (`hooks.manifest.json`), Subagents (`subagents/*.md`), and Shared Session Handoff Memory (`memory/`).
- 9 client adapters: Antigravity, Claude Code, Claude Desktop, Codex CLI & Desktop, Cursor, Windsurf, GitHub Copilot, Gemini CLI, and OpenCode.
- `--import` migration from existing client skill directories and MCP configurations.
- Automatic lazy timestamped backups, semantic JSON diffing, and surgical Codex TOML patching (`node_repl`, `preferences`, `permissions`, `.system` skills preserved).
- Comprehensive documentation (`docs/how-it-works.md`, `docs/architecture.md`, `docs/clients.md`, `docs/hooks.md`, `docs/handoff.md`, `docs/troubleshooting.md`).
- Cross-platform automated TypeScript unit & integration test suite (`node --test`) and GitHub Actions CI matrix.
- Cross-platform **Braid Desktop** Electron + React + Tailwind CSS app in `desktop/` (Loom Topology, visual MCP/Rules/Skills/Hooks/Subagents editors, Handoff Center, Dry-Run Diff & Backup Browser, and `electron-builder` installers).
