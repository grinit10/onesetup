# Changelog

All notable changes to Onesetup are documented in this file.

## [Unreleased]

## [0.3.6] - 2027-01-02

### Added
- Context optimization now includes **Antigravity** (`run_command` / `PreToolUse` with strict protojson `overwrite`) and **GitHub Copilot** (`preToolUse` with `modifiedArgs`), plus Codex Windows shell tool matchers (`exec_command` and `shell`).
- Safe single leading `cd <dir> && <cmd>` prefix handling in the context optimizer on POSIX shells (never auto-allowed for Claude Code, skipped on PowerShell).
- Full **GitHub Copilot** adapter support across both global (`~/.copilot/copilot-instructions.md`, `skills/`, `mcp-config.json`, `hooks/onesetup.json`, `agents/*.agent.md`) and workspace (`.github/hooks/onesetup.json`, `.github/agents/*.agent.md`) scopes, with `bash`/`powershell` hook parsing in `audit` and context hook detection.
- Desktop Codex hook management: detects and surgically re-enables `[features] hooks = false` in `~/.codex/config.toml` (without forging `[hooks.state]` trust hashes), adds **Enable hooks in Codex**, **Open Codex to approve**, and **Check approval** buttons, and live-watches `~/.codex/config.toml` + window focus to refresh approval status automatically.

### Fixed
- Context savings now include oversized RTK OSS v1.3.0 outputs excluded from `rtk gain --daily`'s ~30k-char headline cap by reading `--daily --history --format json` and adding only entries strictly above 7,500 input tokens within the last 7 days without double-counting.
- Antigravity context hook IDs are now preserved and pruned accurately alongside user-defined hooks during `context on/off` and invalid-config ordinary syncs.

## [0.3.5] - 2026-12-31

### Added
- Opt-in `auto-mode` (`autoMode` in `context.json`) switch allowing shell command rewriting in Claude Code auto mode while omitting `permissionDecision: 'allow'` so Claude Code's classifier stays in control.
- Per-agent context hook switches (`claude-code`, `codex`, `cursor`) in both `onesetup context enable|disable` and the desktop app's **Shorter tool output** panel.
- Read-only Codex `/hooks` approval status in `onesetup context status` and the desktop app, with a **Copy /hooks** action routed through the Electron main-process clipboard.
- One-click **Install shell backend**, **Turn on savings**, and **Resume tracking** actions in the desktop app when RTK is missing or savings collection is off.

## [0.3.4] - 2026-12-30

### Added
- Generic, filename-agnostic foreign persona sanitization (`stripForeignPersona`, `prepareInstructionsForClient`) enabled by default across all 9 persona-sensitive coding tools (opt out with `profile.sanitizePersona: false`), keeping shared tone/style instructions intact while preserving full persona text in Hermes and OpenClaw.
- Automatic discovery of custom global instruction docs (`~/.agents/<name>.md`) and top-level workspace instruction docs (`<repo>/.agents/<name>.md`), with optional YAML frontmatter (`title`, `description`, `targets`, `excludeTargets`) and automatic inlining of non-glob scoped rules into single-file clients (`antigravity`, `gemini-cli`, `codex`, `devin`, `hermes`, `openclaw`).
- Per-client profile overrides (`profile.perClient` in `onesetup.config.json`) controlling exactly which built-in and custom profile docs each client receives.
- Inline conditional Markdown directives (`<!-- onesetup:only ... -->` / `<!-- onesetup:exclude ... -->`) inside `AGENTS.md`, profile docs, and scoped rules (code-fence aware).
- `targets` and `excludeTargets` YAML frontmatter filtering (with stale symlink/file pruning) for skills (`SKILL.md`), subagents (`subagents/*.md`), slash commands (`commands/*.md`), and scoped rules (`rules/*.md`).
- Modular scoped rules in `.agents/rules/<name>.md`, compiled to native formats for Cursor (`.cursor/rules/*.mdc`), GitHub Copilot (`.github/instructions/*.instructions.md`), Windsurf (`.windsurf/rules/*.md`), and Claude Code (`rules/*.md`).
- Best-practice compatibility linter (`CLIENT_SPECS` + `lintRenderedRules`) surfaced in `sync`, `rules-preview`, `audit`, and Desktop `Instructions` previews: flags foreign agent identity overrides, Windsurf's 6,000-character rule limit (32,000-character advisory limit on other clients), malformed conditional directives, skill descriptions over 1,024 characters, and Devin/Claude Code global rule duplication.
- Expanded `getRulesPreview` and Desktop `Instructions` preview tabs to cover all rule-reading clients with inline compatibility warnings.
- Upstream spec verification script (`scripts/check-upstream-specs.mjs`, `npm run check:upstream`, `npm run check:upstream:offline`) and weekly GitHub Actions workflow (`.github/workflows/upstream-specs.yml`).
- Version-aware background watcher lifecycle: `watch.lock` now records `version`, global syncs/enables record the highest version in `.state/version.json` so older watchers refuse to downgrade `~/.agents/`, and `upgradeWatcher()` refreshes stale login startup entries and restarts older running watchers on CLI postinstall, installed CLI runs, `onesetup watch start`/`enable`, and desktop app startup.

- Desktop **Memory & soul** has a **Keep each agent's own identity** checkbox for `profile.sanitizePersona`. `onesetup watch status` now shows the running watcher's version, like the desktop app.

- The desktop app updates by itself. When the background watcher, the CLI, an agent, or an editor changes `~/.agents/` or the project's `AGENTS.md` and `.agents/`, the window reloads quietly within a moment; it also re-reads when you switch back to it. Reloads wait while you have unsaved edits or an action is running, so they never overwrite what you are typing.

### Changed
- Reading files no longer greys out every button in the desktop app: only actions you start do. Switching between "All projects" and a project keeps the current page on screen, dimmed, until the other one is ready, instead of flashing a loading screen.
- The desktop app upgrades an older background watcher after its window opens, instead of holding the window back for up to a few seconds while the old watcher stops.
- Desktop **Instructions** previews mark agents with warnings with an icon and screen-reader text instead of a bare `!`, and the warning list has a heading naming the agent.
- The README now covers every feature: a full feature tour, benchmark highlights, every command, and a per-agent support table, plus a short glossary and step-by-step guides that say what each command does. A duplicated paragraph is removed.
- Benchmarks rerun on 2026-12-30 (Linux, Node.js v24.24.0) with Onesetup 0.3.3 against the latest ruler 0.3.47 and rulesync 58.0.0, and continues 4.1.1. Every result is unchanged.

### Fixed
- The desktop subagent editor no longer replaces unsaved edits when the subagent list reloads, and asks before opening another subagent or starting a new one with unsaved edits.

## [0.3.3] - 2026-12-23

### Added
- Slash commands: put prompts in `.agents/commands/<name>.md` and sync writes them for Claude Code, Cursor, OpenCode, Codex (global), Copilot (repository), and Gemini CLI (as `.toml`). `$ARGUMENTS` stands for what you type after the command. A command you wrote yourself is a conflict, as with subagents. [Commands](./docs/architecture.md#commandsnamemd)
- Permissions: list rules in `.agents/permissions.json` (`allow`, `ask`, `deny`, in Claude Code's syntax) and sync merges them into Claude Code's `settings.json` and Cursor's CLI settings. Rules you wrote are kept, and only the ones Onesetup added are ever removed. Cursor can only match the first word of a shell command, so a narrower "allow" is left out and a "deny" is widened, never loosened, and sync says so. [Permissions](./docs/architecture.md#permissionsjson)
- `onesetup plugins list` and `onesetup plugins import [name...]` take the Claude Code plugins you have installed apart into `.agents/`: their skills, commands, subagents, and MCP servers. The next sync carries them to every agent. Hooks and anything that runs a file inside the plugin folder are not imported, and sync says which.
- `onesetup skills add <owner/repo[@ref]> [name...]`, `skills list`, and `skills update` take skills from another git repository into `.agents/skills/`. Only `owner/repo` and `https://` sources are accepted. Each skill is recorded in `.agents/skills-lock.json`, and `update` never replaces a skill you edited unless you pass `--force`.

### Fixed
- A `.agents/skills` that Git checked out as a text file (symlinks turned off on Windows) is now followed to the folder it names, instead of stopping sync. The folder must be inside the repository. Skills added by `skills add`, `plugins import`, and `init` go into that folder. Other linked folders, such as `.agents/subagents`, still stop with the existing message.

## [0.3.2] - 2026-12-18

### Fixed
- When refreshing agent hooks fails after `context enable` or `disable` saved a setting, the error now says the setting was saved and how to retry.

### Added
- Claude Code now shortens output from much more than Git: test runners, build and package tools, linters, containers, cloud and network tools, and on macOS and Linux file and search commands. Onesetup asks RTK OSS how to rewrite each plain command, and RTK checks your Claude Code permission rules first. Codex and Cursor still shorten only the read-only Git display commands.
- Turn each part and each group of commands on or off. `onesetup context enable|disable <name>...` accepts `shell`, `native`, `metrics`, and the groups `git`, `github`, `files`, `tests`, `build`, `lint`, and `infra`. **Shorter tool output** on desktop Home has the same switches. Group changes apply to the next command with no restart. [Context settings and coverage](./docs/context.md)

## [0.3.1] - 2026-12-17

### Fixed
- The desktop app opens a project whose `.agents/skills` or `.agents/subagents` is a file, which is how Git checks out a linked folder on Windows when symlinks are turned off. Home shows how to restore the link, and `onesetup audit` no longer stops at such a file ([#19](https://github.com/grinit10/onesetup/issues/19)).
- `sync` and `init` never replace a folder that sits where a file such as `CLAUDE.md` belongs. They stop and name it instead.
- A file where Onesetup or an agent keeps a folder no longer breaks the memory, sessions, and backups views. Where `sync` or `init` needs that folder, the error names the file and says what to do.
- Undoing a failed sync restores a file that had just been replaced with a link to a folder.
- Home now shows sync warnings and offers file locations and recovery guidance for instruction, profile, MCP server, hook, skill, and subagent conflicts.
- Memory sync identifies conflicts by project and links to the affected setup. Undo lists individual files it skipped.
- Snapshot restore can put back a file that `sync --adopt` replaced with a skill link.
- `switch` reports a setup failure even when the foreground agent exits successfully.
- `context on` detects supported agents independently of the global sync targets. Global CLI setup retries failed hook registrations on later invocations.
- `context off` saves your opt-out even when a client hook file is unreadable. Regular sync warns about invalid context settings and preserves existing context hooks.
- Desktop installers use the Onesetup layers icon.

### Added

- Global npm installs and **Install command** in the desktop app enable context optimization for detected Claude Code, Codex, and Cursor installations. `onesetup context off` saves the user's preference across reinstalls. [Context settings and coverage](./docs/context.md)
- **Context savings** on desktop Home shows seven days of local savings by agent and displays Codex-reported token usage separately.
- Home can merge plain Markdown instruction and profile conflicts into the shared setup and sync the affected agent. Changed files are backed up.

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
