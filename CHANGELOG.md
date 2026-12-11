# Changelog

All notable changes to Onesetup are documented in this file.

## [Unreleased]

## [0.2.0] - 2026-12-11

### Upgrading from 0.1.0
- The project is now called Onesetup, and the command is `onesetup`. Existing `braid.config.json` files and `braid-*` Antigravity plugin folders keep working under their old names, and files that braid generated are still recognized.
- Hook scripts in `.agents/hooks/` are not updated automatically, except the session hook when you turn on automatic capture. Replace them with the two `.mjs` files from `templates/` to get the corrected git guardrail and room for captured handoffs.
- Remove `.agents/.state/` from your repository's `.gitignore` and commit that folder.
- `onesetup sync` no longer overwrites hand-written content. Run `onesetup init --import` to bring it into `.agents/`, or `onesetup sync --adopt` to replace it.

### Added
- `onesetup switch <client>` captures the current session, syncs that client's setup, and continues the work there. It reports whether the setup was applied, already matched, conflicted, was skipped, or failed.
- Desktop: **Install command** makes `onesetup` available in your terminal without npm or administrator rights. A copy installed with npm is left alone and is the one that runs.
- `onesetup handoff sessions` lists the sessions of the current worktree, and `--session <id>` continues one of them.
- `onesetup handoff auto on` keeps the handoff note up to date after every answer in Claude Code and Codex.
- `onesetup audit` looks for leaked keys, risky MCP servers, unsafe hooks, and hidden text in the configuration of all clients.
- Desktop: a Continue Work page where you can pick a session, edit the note, and review the exact setup changes before the next agent starts. Also an automatic capture switch and a Security Check page.
- Benchmarks in `benchmark/` with other sync and handoff tools, including results for Ruler, Rulesync, and continues, and a [feature comparison](./docs/comparison.md).
- `targets` for hooks.
- `onesetup handoff capture` writes the handoff note from the latest Claude Code, Codex, Copilot CLI, Gemini CLI, or Cursor session, with known credential formats removed. The desktop app has a Capture button for it.
- A `devin` client for Devin Desktop and Devin CLI, where Windsurf's documentation now points.
- `--no-import` for `onesetup init`.
- `onesetup restore` undoes a sync, an init, or an earlier restore, byte for byte.
- `--diff` shows every planned change, with credentials redacted.
- Conflicts: content Onesetup did not create is left alone and reported. `--adopt` replaces it.
- `init --import` also imports hand-written instructions.
- Cursor hooks and subagents.
- The `sse` transport, and `native` for settings that only one client understands.
- ESLint, a release workflow, a security policy, and issue and pull request templates.

### Changed
- The first `onesetup init` in a repository imports its instructions and MCP servers, and selects the clients it already uses instead of a fixed list.
- The session hook passes on up to 5,000 characters of a handoff instead of 1,200.
- A sync is now planned completely before anything is written, and rolled back if a write fails.
- JSON and TOML are handled by `jsonc-parser` and `smol-toml`, which are Onesetup's first runtime dependencies. Comments, formatting, and line endings in client files are preserved.
- Managed items are tracked per client. The state file in a repository should now be committed.
- Remote MCP servers use each client's own field names, including `httpUrl` for Gemini CLI, `serverUrl` for Antigravity, and `http_headers` for Codex.
- Running Onesetup in the home directory no longer treats it as a repository.
- Desktop: experimental status, Electron 45, real diffs and conflicts in the preview, and undo for a whole run.

### Fixed
- Links that git checked out as text files, which is common on Windows, crashed `init` or were overwritten. Onesetup now explains how to fix them and changes nothing.
- A sync failed when two clients share one file through a link, such as `.cursor/mcp.json` and `.mcp.json`.
- A repository that only had a handoff note was treated as set up, so a sync added files to it. The same now goes for `~/.agents/` when it only holds archived handoffs.
- `onesetup init` in a repository with a `CLAUDE.md` but no `AGENTS.md` created a generic `AGENTS.md` without the project's instructions.
- MCP entries that only lacked the default `type` field were rewritten.
- `handoff init` followed links out of the repository, and wrote to a subfolder when run from one.
- `init --import --force` could delete skills.
- Hand-written `CLAUDE.md` and similar files could be replaced, so their rules stopped applying.
- Importing Codex servers lost settings, and some generated Codex files were not valid TOML.
- An MCP server of your own with the same name as a canonical one was overwritten or deleted.
- `handoff init` and `handoff archive` could overwrite an earlier handoff.
- `onesetup check` always failed on a fresh clone.
- Hook scripts outside `hooks/` were added again on every sync.
- Servers removed from `mcp.json` could stay behind in client files.
- `onesetup doctor` crashed on invalid files instead of reporting them.
- Desktop: editing an MCP server dropped its headers and split arguments that contain spaces. The handoff page looked in the selected folder instead of the repository root. Packaged builds included the entire repository.
- Desktop: with a broken `mcp.json`, the rules of one scope stayed on screen after switching to another, and could be saved there.
- Desktop: **New Subagent** did nothing, saving a subagent could create a second file that stopped every sync, backups of a repository could not be opened, and restoring a single binary file damaged it.
- Desktop: errors are now shown for every action. Deleting, undoing a run, and leaving unsaved edits ask first, and a deleted MCP server or subagent can be restored from its backup.
- Desktop: everything can be reached with the keyboard, form fields have labels, and buttons have enough contrast.

### Security
- On Windows, git is no longer started from the repository's own folder.
- A repository can no longer make Onesetup write, delete, or restore files outside itself.
- Hook script paths can no longer add shell syntax to generated commands.
- The git guardrail parses commands, which closes several bypasses and removes false alarms. It now also covers commands sent as a list of words, `timeout`, home directories written as a full path, `git stash clear`, and deleting remote branches.
- `--diff` showed the inside of private keys that span several lines.
- Desktop: the packaged window no longer allows inline scripts, and the main process only answers the app's own page.
- Releases are built and tested in jobs that cannot publish.
- Backups and new global files are private to the current user, and repository backups are ignored by git.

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
