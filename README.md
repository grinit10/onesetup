# Onesetup

Onesetup helps you **continue a coding task in another AI agent** and **share the same instructions, skills, and tools across agents**. It runs locally and requires no Onesetup account.

[![CI](https://github.com/grinit10/onesetup/actions/workflows/ci.yml/badge.svg)](https://github.com/grinit10/onesetup/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

[Desktop walkthrough](#use-the-desktop-app) · [CLI setup](#install-the-cli) · [Switch agents](#continue-a-task-in-another-agent) · [Sync your setup](#share-one-setup-across-agents) · [Supported agents](#supported-agents)

## Use the desktop app

[![Watch the Onesetup Desktop walkthrough](./docs/assets/desktop-walkthrough.png)](./docs/assets/desktop-walkthrough.mp4)

[Watch or download the narrated desktop walkthrough (MP4)](./docs/assets/desktop-walkthrough.mp4) · [Read the transcript](./docs/desktop-walkthrough.md)

Onesetup Desktop is experimental. It runs on Windows, macOS, and Linux. To start it from source, install [Node.js 20 or later](https://nodejs.org/) and Git, then run these commands in a terminal.

```bash
git clone https://github.com/grinit10/onesetup.git
cd onesetup
npm install
npm run desktop:install
npm run desktop:dev
```

The [desktop guide](./docs/desktop.md) covers troubleshooting the local launch and building unsigned installers.

1. Open **Home** and click **Change project** to pick your project folder.
2. Choose **All projects** for your personal setup or **Only <project>** for a setup shared with the team. If the project has no setup yet, click **Add a setup to this project**. For a new personal setup, choose **Use what my agents have** to import your settings or **Start empty**.
3. Use **Instructions**, **Skills**, or **MCP servers** to manage what your agents receive. On **Home**, click **Show the changes first** to review pending changes, then **Update agents** to apply them.
4. To switch agents, open **Continue work** and pick the source session and the next agent. Choose how to open it, or select **only save the note**. Click **Preview**, review or edit the handoff note, then confirm.
5. Open **Undo & backups** to inspect backups or restore an earlier configuration.

## Install the CLI

Install [Node.js 20 or later](https://nodejs.org/) and Git. From a terminal, clone the repository and install the command.

```bash
git clone https://github.com/grinit10/onesetup.git
cd onesetup
npm install
npm run build
npm install -g .
onesetup detect
```

`onesetup detect` lists the agents Onesetup finds on your computer. If you already cloned the repository for the desktop app, start with `npm run build` from the same folder.

## Reduce context automatically

Global npm installs and the desktop app's **Install command** enable context
optimization and local savings tracking for detected Claude Code, Codex, and
Cursor installations. Restart running agents and review the Onesetup hooks in
Codex with `/hooks` to trust them. Onesetup uses RTK OSS to shorten the output of
Git, test runners, build tools, linters, and container and cloud commands in
Claude Code, and of read-only Git commands in Codex and Cursor. Claude Code can
also preview long logs and fold repeated lines in plain-text MCP results.

Run `onesetup context status` to check which hooks are registered. Run
`onesetup context disable tests build` to stop shortening one kind of command,
or `onesetup context off` to opt out across upgrades and reinstalls. To see recent
savings, open **Home** under **All projects** in the desktop app.
[Context settings and coverage](./docs/context.md)

## Continue a task in another agent

If you reach a usage limit in Claude Code, open a terminal in the project where you were working. Preview the handoff, then run the second command to continue in Codex.

```bash
onesetup switch codex --dry-run
onesetup switch codex
```

The first command previews the handoff. The second captures the task from a local session, syncs any Onesetup configuration for Codex, and opens Codex in the same project. You can use the handoff even if you have yet to set up configuration sync.

[![Watch the narrated CLI handoff demo](./docs/assets/cli-handoff.png)](./docs/assets/cli-handoff.mp4)

[Watch or download the narrated CLI handoff demo (MP4)](./docs/assets/cli-handoff.mp4). It shows how to list earlier sessions, prepare a handoff with `--no-open`, and review the note before starting Codex.

The handoff note gives the next agent your latest request, relevant earlier instructions, and the files that changed. Onesetup builds it from local session data, redacts known credential formats, and saves the note in a Git-ignored location.

- Run `onesetup handoff sessions` to list earlier sessions, then `onesetup switch codex --session <id>` to pick one.
- Run `onesetup handoff init` to write a note yourself if Onesetup cannot read the source agent’s sessions.
- Run `onesetup handoff auto on` to keep a note ready with Claude Code or Codex. Automatic capture needs a global setup.

See the [handoff guide](./docs/handoff.md) for session support and shared memory.

## Share one setup across agents

Choose where your setup should apply. You can use both scopes.

| Scope | Where you edit | Who uses it |
| --- | --- | --- |
| **Global** | `~/.agents/` in your home folder | Your agents across projects on this computer |
| **Workspace** | `AGENTS.md` and `.agents/` in the project | Teammates who use that repository |

For a repository, run these commands from its root. Workspace initialization imports supported existing configuration by default.

```bash
onesetup init --scope workspace
onesetup sync --scope workspace --diff
onesetup sync --scope workspace
```

For your personal setup, use `onesetup init --scope global --import` and replace `workspace` with `global` in the sync commands.

Edit `AGENTS.md` for instructions, `.agents/skills/` for skills, and `.agents/mcp.json` for access to external tools and services. Slash commands go in `.agents/commands/`, permission rules in `.agents/permissions.json`, and hooks and subagents also live under `.agents/`. `onesetup plugins import` brings in what your Claude Code plugins offer, and `onesetup skills add owner/repo` takes skills from another repository. Onesetup writes the formats each agent understands. Use `--diff` to preview, then run sync again to apply. If Onesetup finds an existing file it cannot safely update, it reports a conflict and leaves the file alone.

For conflicts in the desktop app, use the file or folder actions on Home to compare the agent and shared versions. Follow the guidance for that conflict, then choose **Update agents**. Home also shows sync warnings. **Memory & soul** links to the affected setups after a memory sync, and **Undo & backups** lists any files an undo skipped.

For plain Markdown conflicts, **Merge and sync** appends the agent's text to the shared file, backs up changes, and updates the affected agent.

For teams, commit the shared setup and generated files. Run `onesetup check --scope workspace` in CI to catch configuration drift. See the [configuration reference](./docs/architecture.md) and [hooks guide](./docs/hooks.md).

## Check or undo changes

| Command | What it does |
| --- | --- |
| `onesetup check` | Checks whether agent configuration matches your setup |
| `onesetup doctor` | Diagnoses broken configuration files and skill links |
| `onesetup audit` | Looks for exposed credentials, risky MCP servers and hooks, and settings that bypass approval |
| `onesetup restore --scope workspace --list` | Lists workspace backups |
| `onesetup restore --scope workspace` | Restores the latest workspace backup. Add `--id <backup>` to choose one |

Use `--scope global` to restore a personal setup. See the [command reference](./docs/commands.md) and [security check guide](./docs/security-check.md).

## Supported agents

Onesetup supports Claude Code, Claude Desktop, Codex, Cursor, Antigravity, GitHub Copilot, Devin, OpenCode, Hermes, OpenClaw, and legacy Gemini CLI and Windsurf configurations. Sync features, session capture, and launch behavior vary by agent. See the [client reference](./docs/clients.md) for supported scopes and file formats or the [handoff guide](./docs/handoff.md) for switching support.

## More help

- [Usage reporting: anonymous counts are on by default, how to turn them off, and the data collection declaration](./docs/adoption.md)

- [Troubleshooting](./docs/troubleshooting.md) and [FAQ](./docs/faq.md)
- [How Onesetup works](./docs/how-it-works.md), [comparison with other tools](./docs/comparison.md), and [benchmarks](./benchmark/README.md)
- [Using Onesetup as a library](./docs/library.md)
- [Contributing](./CONTRIBUTING.md), [reporting vulnerabilities](./SECURITY.md), and the [MIT license](./LICENSE)
