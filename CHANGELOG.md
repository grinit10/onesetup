# Changelog

All notable changes to `agent-braid` (`braid`) are documented in this file.

## [0.1.0] - 2026-12-10
### Added
- Zero-dependency cross-platform CLI (`braid` / `agent-braid`) supporting `init`, `sync`, `check`, `doctor`, `detect`, and `handoff`.
- Canonical `.agents/` specification covering Rules (`AGENTS.md`), Skills, MCP Servers (`mcp.json`), Lifecycle Hooks (`hooks.manifest.json`), Subagents (`subagents/*.md`), and Shared Session Handoff Memory (`memory/`).
- 9 client adapters: Antigravity, Claude Code, Claude Desktop, Codex CLI & Desktop, Cursor, Windsurf, GitHub Copilot, Gemini CLI, and OpenCode.
- `--import` migration from existing client skill directories and MCP configurations.
- Automatic timestamped backups and surgical TOML/JSON state preservation (`node_repl`, `preferences`, `permissions`, `.system` skills).
- Cross-platform automated unit and integration test suite (`node --test`) and GitHub Actions CI matrix.
