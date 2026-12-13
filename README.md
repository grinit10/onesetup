# Onesetup

**Hit a limit in one AI coding agent? Continue the same work in another, with the same setup.**

[![CI](https://github.com/grinit10/onesetup/actions/workflows/ci.yml/badge.svg)](https://github.com/grinit10/onesetup/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
![Node.js 20 or later](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)

```bash
onesetup switch codex
```

![Onesetup captures a Claude Code session in a sample project and prepares the handoff to Codex](./docs/assets/demo.gif)

Works with **Claude Code**, **Codex**, **Cursor**, **GitHub Copilot**, **Antigravity**, **Devin**, **OpenCode**, and **Gemini CLI**. It runs on your computer and needs no account.

[Install](#install) · [Switch agents](#switch-agents-mid-task) · [One setup](#one-setup-for-every-agent) · [Undo](#undo-a-change) · [Security check](#check-your-setup-for-risks) · [Supported agents](#supported-agents) · [Commands](#commands) · [Problems](#common-problems) · [Docs](#documentation)

## Highlights

- **Continue unfinished work** in another agent with one command, even when the first one can no longer answer.
- **Write your setup once.** Instructions, skills, MCP servers, hooks, and subagents live in one place and are written in each agent's own format.
- **Your configuration is safe.** Onesetup only changes what it wrote, reports conflicts instead of overwriting, and can [undo every sync](#undo-a-change).
- **Look before anything changes.** `--diff` shows every line, with known credentials hidden.
- **Control each MCP server.** Local, HTTP, and SSE servers can be [switched off, sent to only some agents, or given settings for one agent](./docs/architecture.md#mcpjson).
- **Hooks in every agent that supports them.** A [git guardrail](./docs/hooks.md#the-git-guardrail) against destructive commands is included, and you can [add your own](./docs/hooks.md#adding-your-own).
- **Shared memory.** Keep [team decisions and personal notes](./docs/handoff.md#memory-layers) where every agent can find them.
- **Find risks.** `onesetup audit` looks for leaked keys, unsafe MCP servers, and settings that skip approval.
- **Made for CI.** `onesetup check` fails when generated files are out of date.

There is also an experimental [desktop app](./docs/desktop.md) to review and edit a handoff before you switch, and to manage your instructions, skills, MCP servers, and backups.

## Install

You need [Node.js](https://nodejs.org) 20 or later. Onesetup is not on npm yet, so install it from this repository:

```bash
git clone https://github.com/grinit10/onesetup.git
cd onesetup
npm install
npm run build
npm install -g .
```

Run `onesetup detect` to see which of your agents it finds.

## Switch agents mid-task

Say you reach a usage limit in Claude Code. In the same repository, run:

```bash
onesetup switch codex
```

1. **It captures the work** from your last session: what you asked for, where the agent stopped, what is left, and which files changed.
2. **It syncs the setup** of the agent you are moving to, if you [keep one with Onesetup](#one-setup-for-every-agent).
3. **It opens the next agent** in the same folder and has it continue.

You do not need to prepare anything. The next agent gets a short note like this one:

```markdown
- **Last Agent:** Claude Code (session 3f2a9c10…)
- **State:** the agent stopped before finishing the latest request

## Latest request
> Now add tests for expired codes

## Earlier requests
- Add discount codes to the cart. Never change src/cart.js.
```

It is quoted from the session files on your computer, not written by an AI model. Onesetup itself sends nothing anywhere, git ignores the note, and known credential formats are removed from it.

```bash
onesetup switch codex --dry-run         # look first, and change nothing
onesetup handoff sessions               # list earlier sessions
onesetup switch codex --session 3f2a    # continue one of those
onesetup handoff auto on                # keep the note up to date after every answer
```

Automatic capture works in Claude Code and Codex, and needs your [global setup](#set-up-your-computer). Read more in [Handoffs](./docs/handoff.md).

## One setup for every agent

You edit one set of files, and Onesetup writes the rest:

| You edit | Onesetup writes, for example |
| :--- | :--- |
| `AGENTS.md` | `CLAUDE.md`, `.cursor/rules/agents.mdc` |
| `.agents/mcp.json` | `.mcp.json`, `.cursor/mcp.json`, `.codex/config.toml` |
| `.agents/skills/` | `.claude/skills/`, `.cursor/skills/` |
| `.agents/hooks.manifest.json` | `.claude/settings.json`, `.codex/hooks.json` |
| `.agents/subagents/` | `.claude/agents/`, `.codex/agents/` |

There are two places for these files, and you can use either or both:

- **Global:** `~/.agents/` in your home folder, for your own preferences everywhere on this computer.
- **Workspace:** `AGENTS.md` and `.agents/` in a repository, for the whole team.

### Set up your computer

```bash
onesetup init --scope global --import    # create ~/.agents/ and bring in what you already have
onesetup sync --scope global --diff      # look at every change first
onesetup sync --scope global             # apply it
```

### Set up a repository

Run the same commands in the repository's main folder. `--import` is the default here:

```bash
onesetup init --scope workspace
onesetup sync --scope workspace --diff
onesetup sync --scope workspace
```

`init` chooses the agents the repository already uses. An existing `CLAUDE.md` becomes the start of `AGENTS.md`. Commit `AGENTS.md`, `.agents/`, and the generated files, and run `onesetup check --scope workspace` in CI to catch edits made in the wrong place.

### Make a change

Edit your file, then run `onesetup sync`. For example, this `mcp.json` gives every agent the same two servers:

```json
{
  "version": 1,
  "servers": {
    "docs": { "transport": "http", "url": "https://mcp.example.com/mcp" },
    "git": { "command": "uvx", "args": ["mcp-server-git"] }
  }
}
```

[The `.agents/` folder](./docs/architecture.md) describes every file and its format.

### Undo a change

```bash
onesetup restore --scope global --list           # what can be undone
onesetup restore --scope global                  # undo the latest change
onesetup restore --scope global --id <backup>    # undo a particular one
```

This puts back the exact bytes that were there before. Every change is also worked out before anything is written: if a file cannot be read, the sync stops, and if a write fails, everything is rolled back. The [test suite](./test/integration) covers this for all ten agents, and the [benchmark](./benchmark/README.md) compares it with other tools.

## Check your setup for risks

```bash
onesetup audit
```

This looks for keys written directly in a file, MCP servers and hooks that download and run code, settings that let an agent act without asking, and invisible text in instructions. It only reads files, and never prints the values it finds. See [everything it checks](./docs/security-check.md).

## Supported agents

| Agent | Name in commands | Switch from | Switch to | Instructions | Skills | MCP servers | Hooks | Subagents |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Claude Code | `claude-code` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Codex | `codex` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| GitHub Copilot | `copilot` | ✓ | ✓ | repository | ✓ | repository | — | — |
| Cursor | `cursor` | ✓ ¹ | opens | repository | ✓ | ✓ | ✓ | ✓ |
| Antigravity | `antigravity` | ✓ ¹ | opens | ✓ | ✓ | ✓ | ✓ | ✓ |
| Devin | `devin` | note | ✓ | ✓ | ✓ | ✓ | — | — |
| OpenCode | `opencode` | note | opens | repository | global | ✓ | — | — |
| Claude Desktop | `claude-desktop` | — | — | — | — | ✓ ² | — | — |
| *Legacy:* Gemini CLI ³ | `gemini-cli` | ✓ | ✓ | ✓ | — | global | — | — |
| *Legacy:* Windsurf ⁴ | `windsurf` | note | — | repository | — | global | — | — |

- **note:** Onesetup cannot read its sessions. Ask the agent to write the handoff note, or start one with `onesetup handoff init`.
- **opens:** The agent opens, and Onesetup tells you what to ask it.
- **repository** or **global:** Synced in that scope only. ✓ means both.
- **—** means Onesetup does not support it yet, not that the agent lacks the feature.

1. Cursor and Antigravity do not document their session files, so this may stop working after an update.
2. Global scope and local (stdio) servers only.
3. Google moved most Gemini CLI users to Antigravity in June 2026. Paid API keys still work with it.
4. Use `devin` on current versions. `windsurf` writes the files that older ones used.

The exact files are in the [client reference](./docs/clients.md).

## Commands

| Command | What it does |
| :--- | :--- |
| `onesetup switch <agent>` | Capture the current work, sync the agent's setup, and continue there |
| `onesetup handoff` | Manage the note: show, capture, write, or archive it |
| `onesetup init` | Create the `.agents/` folder |
| `onesetup sync` | Write your setup to your agents |
| `onesetup check` | Tell you whether anything is out of sync |
| `onesetup restore` | Undo a sync or an init |
| `onesetup doctor` | Find broken configuration files and skill links |
| `onesetup detect` | List the supported agents and whether they are installed |
| `onesetup audit` | Look for leaked keys and risky settings |

The [command reference](./docs/commands.md) has every option. You can also [use Onesetup from code](./docs/library.md).

## Common problems

| What you see | What to do |
| :--- | :--- |
| `No .agents/ directory found` | Run `onesetup init` first. Add `--scope workspace` for a repository. |
| `Nothing to hand over` | Run the command in the folder where you used the other agent, or write a note with `onesetup handoff init`. |
| `CONFLICTS (left untouched)` | Something you wrote is in the way, and was left alone. Move it into `.agents/`, rename it, or replace it with `onesetup sync --adopt`. |
| `DRIFT DETECTED` | Your agents' files differ from your setup. Look with `onesetup sync --diff`, then run `onesetup sync`. |
| Hooks do nothing in Codex | Run `/hooks` in Codex to approve them. |

More in [Troubleshooting](./docs/troubleshooting.md) and [Questions and answers](./docs/faq.md).

## Documentation

| Page | What is in it |
| :--- | :--- |
| [Handoffs](./docs/handoff.md) | Continuing work in another agent, automatic capture, and shared memory |
| [The `.agents/` folder](./docs/architecture.md) | Every file you can edit, and its format |
| [Command reference](./docs/commands.md) | Every command and option |
| [Client reference](./docs/clients.md) | Paths and formats for each agent |
| [Hooks](./docs/hooks.md) | The git guardrail, and writing your own hooks |
| [Security check](./docs/security-check.md) | What `onesetup audit` looks for |
| [Questions and answers](./docs/faq.md) | Privacy, cost, teams, and removing Onesetup |
| [Troubleshooting](./docs/troubleshooting.md) | Problems and fixes |
| [Comparison](./docs/comparison.md) | Ruler, Rulesync, continues, CC Switch, and others |
| [How Onesetup works](./docs/how-it-works.md) | Planning, conflicts, backups, and adding support for an agent |
| [Library](./docs/library.md) | Using Onesetup from code |

## Contributing

Bug reports and corrections to agent formats are very welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md), and [SECURITY.md](./SECURITY.md) to report a vulnerability. [MIT](./LICENSE) licensed.
