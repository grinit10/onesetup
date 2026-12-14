# Changelog

All notable changes to Onesetup are documented in this file.

## [Unreleased]

### Changed
- The desktop app has its own icon: three strands, one for each agent, fan in as the flag of a "1" and braid into its stem, in place of the default Electron icon. `desktop/build/icon.mjs` generates its source, `desktop/build/icon.svg`.

## [0.3.0] - 2026-12-14

### Added
- Hermes Agent and OpenClaw are supported, bringing the total to 12 clients. `switch hermes` continues work in Hermes, and `switch openclaw` opens OpenClaw.
- `switch --app` opens the Claude, Codex, Hermes, or Antigravity desktop app instead of the terminal client, and copies what to ask it.
- Shared memory and profile: `onesetup memory` shows every agent's memory and whether it is in step with `~/.agents/memory/`. Filled-in profile files (`SOUL.md`, `IDENTITY.md`, `USER.md`, `TOOLS.md`) reach clients that only read one instructions file.
- `onesetup watch` syncs whenever an agent's memory or your setup changes. It can run in the background and start at login (`watch start`, `watch enable`), and follow extra repositories (`watch add`).
- The desktop app has a Memory page.
- Antigravity conversations can now be continued in another agent. `switch`, `handoff capture`, and the desktop app's "Work to continue from" read them from `~/.gemini/antigravity/conversations/` (`--from antigravity`, or `agy`).
- Usage reporting to PostHog for the CLI and the desktop app. Anonymous usage counts are on by default, with a one-time notice; turn them off with `onesetup adoption off`, **Home → Usage reporting**, or `DO_NOT_TRACK=1`, and nothing is sent in CI. Detailed desktop usage (in-app events, error reports, log lines) is opt-in. Distributors set the project in the `posthog` field of `package.json`. See [docs/adoption.md](./docs/adoption.md).

## [0.2.0] - 2026-12-11

Initial release.

### One setup for every agent
- Keep rules, skills, MCP servers, hooks, and subagents in `.agents/`, and sync them to Antigravity, Claude Code, Claude Desktop, Codex, Cursor, Windsurf, Devin, GitHub Copilot, Gemini CLI, and OpenCode. [What each client supports](./docs/clients.md) differs.
- Use a global setup in `~/.agents/` for yourself, and a workspace setup in a repository for the whole team.
- `onesetup init` imports the instructions and MCP servers a repository already has, and selects the clients it already uses.
- `onesetup sync` applies the setup, `onesetup check` finds edits made in the wrong place, and `onesetup doctor` reports problems.
- Limit an MCP server or a hook to certain clients with `targets`, and use `native` for settings that only one client understands.

### Continue work in another agent
- `onesetup switch <client>` captures the current session, syncs that client's setup, and continues the work there.
- `onesetup handoff capture` writes a handoff note from the latest Claude Code, Codex, Copilot CLI, Gemini CLI, or Cursor session, with known credential formats removed.
- `onesetup handoff sessions` lists the sessions of the current worktree, so you can continue a specific one.
- `onesetup handoff auto on` keeps the note up to date after every answer in Claude Code and Codex.

### Safety
- Content that Onesetup did not create is left alone and reported as a conflict. `--adopt` replaces it.
- `--diff` shows every planned change, with credentials redacted.
- A sync is planned completely before anything is written, and rolled back if a write fails.
- `onesetup restore` undoes a sync, an init, or an earlier restore.
- `onesetup audit` looks for leaked keys, risky MCP servers, unsafe hooks, and hidden text in the configuration of all clients.
- An included hook blocks destructive git commands.

### Desktop app (experimental)
- Installers for Windows, macOS, and Linux. They are not signed yet.
- A Home page that says whether your agents are up to date, and what each of them gets.
- Edit instructions, skills, MCP servers, hooks, and subagents, for all projects or for one. A project also shows what it gets from your setup for all projects.
- Continue work: pick a session, edit the note, and review the exact setup changes before the next agent starts.
- Preview changes, undo a whole run, and run a security check.
- **Install command** makes `onesetup` available in your terminal without npm or administrator rights.
- Light and dark versions of the Fallout theme. The app follows your computer, or the version you choose.
