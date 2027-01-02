# Onesetup

**Share one setup across 12 AI coding tools and pick up where you left off when you switch.**

[![CI](https://github.com/grinit10/onesetup/actions/workflows/ci.yml/badge.svg)](https://github.com/grinit10/onesetup/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

Onesetup keeps **12 AI coding agents** (Claude Code, Claude Desktop, Codex, Cursor, Antigravity, GitHub Copilot, Devin, OpenCode, Hermes, OpenClaw, Gemini CLI, and Windsurf) on the same instructions, skills, MCP servers, hooks, subagents, slash commands, permissions, and memory. And when one agent hits its usage limit, Onesetup hands your unfinished task to the next one in a single command.

It runs entirely on your computer, needs no account, and never touches a file it didn't create unless you say so.

[Get started](#get-started) · [Everything it does](#everything-onesetup-does) · [Switch agents](#continue-a-task-in-another-agent) · [Share one setup](#share-one-setup-across-agents) · [Commands](#every-command) · [Supported agents](#supported-agents)

## Why Onesetup

Every agent wants its own instructions file, its own MCP config, its own skills folder, each in a different format and location. Change one and the rest go stale. Hit a usage limit halfway through a task, and the next agent starts from zero.

Onesetup ends both problems:

- **Write it once, every agent gets it.** Your setup lives in one folder, `.agents/`. Onesetup translates it into each agent's native format: `CLAUDE.md`, `.cursor/rules/*.mdc`, `.codex/config.toml`, `.github/instructions/`, and more.
- **Switch agents in one command.** `onesetup switch codex` reads where you left off, writes a handoff note, and opens Codex ready to continue.
- **Never lose your work or your config.** Every change is previewed, backed up, and can be undone byte for byte.

### Proof, not promises

We test Onesetup against other sync and handoff tools in public, reproducible [benchmarks](./benchmark/README.md):

- **12 of 12 real public repositories adopted with zero errors, zero settings lost, and zero instruction lines dropped.** Undo restored every one of them exactly. ([details](./benchmark/EXISTING.md))
- **9 of 9 config-safety checks passed**: hand-written files kept, unknown MCP servers kept, comments in TOML and JSONC kept, broken files caught before anything is written. ([details](./benchmark/RESULTS.md))
- **11 of 11 handoff checks passed**, including open to-do items, files changed by commands, and secrets stripped from the note. ([details](./benchmark/RESULTS.md))

## Get started

**Install the CLI** with [Node.js 20 or later](https://nodejs.org/):

```bash
npm install -g https://github.com/grinit10/onesetup/releases/download/v0.3.4/onesetup-0.3.4.tgz
```

**Try a handoff.** If you hit a Claude Code usage limit mid-task, preview what Codex would receive from a recent Claude Code session in that project. This leaves your configuration untouched and keeps Codex closed.

```bash
onesetup switch codex --from claude-code --dry-run
```

When the handoff looks right, run `onesetup switch codex --from claude-code` to continue in Codex. See [handoff requirements and options](#continue-a-task-in-another-agent).

If you prefer a GUI, get a desktop installer from the [latest GitHub release](https://github.com/grinit10/onesetup/releases/latest).

<details>
<summary>Build from source with Git</summary>

**Desktop app** (Windows, macOS, Linux; experimental):

```bash
git clone https://github.com/grinit10/onesetup.git   # download the code
cd onesetup
npm install                                          # install what Onesetup needs
npm run desktop:install                              # install what the app needs
npm run desktop:dev                                  # open the app
```

Then click **Install command** on **Home** to get the `onesetup` terminal command too, with no npm or admin rights needed. Unsigned installers and troubleshooting: [desktop guide](./docs/desktop.md).

**Command line:**

```bash
git clone https://github.com/grinit10/onesetup.git
cd onesetup
npm install
npm run build          # compile Onesetup
npm install -g .       # make "onesetup" available everywhere
onesetup detect        # list the agents Onesetup found on your computer
```

</details>

**Share your setup across agents:**

```bash
onesetup init --import        # create ~/.agents/, importing what your agents already have
onesetup sync --diff          # see exactly what would change
onesetup sync                 # apply it to every agent
```

[![Watch the Onesetup Desktop walkthrough](./docs/assets/desktop-walkthrough.png)](./docs/assets/desktop-walkthrough.mp4)

[Watch the narrated desktop walkthrough (MP4)](./docs/assets/desktop-walkthrough.mp4) · [Read the transcript](./docs/desktop-walkthrough.md)

## Five words you will see

| Word | What it means |
| :--- | :--- |
| **Agent** | An AI coding tool, such as Claude Code, Codex, or Cursor. |
| **Setup** | Everything your agents should have: instructions, skills, MCP servers, hooks, and more. It lives in `.agents/`. |
| **Sync** | Write your setup into each agent, in that agent's own format. Nothing changes until you sync. |
| **Scope** | Where a setup applies. **Global** = every project on your computer (`~/.agents/`). **Workspace** = one repository, shared with your team (`<repo>/.agents/`). |
| **Handoff** | A note that tells the next agent what you asked for, what was done, and which files changed. |

## Everything Onesetup does

### 1. One setup for every agent

| Feature | What you get |
| :--- | :--- |
| **Instructions** | Write `AGENTS.md` once; every agent reads it in its own format. |
| **Scoped rules** | `.agents/rules/<name>.md` with file globs (such as `*.test.ts`) becomes Cursor `.mdc` rules, Copilot `.instructions.md`, Windsurf rules, and Claude Code rules. Agents that read one file get them inlined. |
| **Custom instruction documents** | Drop any `<name>.md` into `.agents/` (or `~/.agents/`) and it is picked up automatically, with optional frontmatter for title, description, and which agents get it. |
| **Skills** | `.agents/skills/<name>/SKILL.md` is linked into every agent that supports skills. |
| **Skills from other repositories** | `onesetup skills add owner/repo` pulls skills from GitHub, records the exact commit in `skills-lock.json`, and `skills update` refreshes them without overwriting your edits. |
| **Claude Code plugin import** | `onesetup plugins import` unpacks your installed Claude Code plugins (skills, commands, subagents, and MCP servers) so every other agent gets them too. |
| **MCP servers** | One `.agents/mcp.json`, translated into every agent's dialect (JSON, JSONC, TOML, YAML). Limit a server to some agents with `targets`, and keep agent-specific settings in `native`. |
| **Hooks** | One `hooks.manifest.json` for every agent that supports hooks. Three come built in: a **Git safety check** that blocks destructive commands like `git push --force`, **Remember the last task** that hands each new session the handoff note, and **Always keep a note ready**. |
| **Subagents** | `.agents/subagents/<name>.md` becomes a subagent in every agent that has them. |
| **Slash commands** | `.agents/commands/<name>.md` becomes a slash command in Claude Code, Cursor, OpenCode, Codex, Copilot, and Gemini CLI (as TOML). `$ARGUMENTS` is what you type after it. |
| **Permissions** | `.agents/permissions.json` (`allow`, `ask`, `deny`) is merged into Claude Code and Cursor settings. Your own rules are kept, and a Cursor rule is only ever made stricter, never looser. |
| **Profile and soul** | `SOUL.md`, `IDENTITY.md`, `USER.md`, and `TOOLS.md` describe who your agents are and who you are, and reach even the agents that read only one instructions file. |
| **Identity protection** | "You are Hermes" lines are stripped automatically before Claude Code, Codex, Cursor, and other coding tools see them, so each agent stays itself while keeping your shared tone. Hermes and OpenClaw get the full text. |
| **Send to some agents only** | `targets:` / `excludeTargets:` frontmatter on skills, rules, commands, and subagents; `<!-- onesetup:only codex -->` blocks inside any instructions file; per-agent document choices with `profile.perClient`. |
| **Best-practice warnings** | Sync, the desktop preview, and `audit` warn before an agent silently ignores something: Windsurf's 6,000-character rule limit, oversized rules elsewhere, skill descriptions over 1,024 characters, identity overrides, malformed conditional blocks, and duplicated global rules. |
| **Kept up to date** | A weekly CI job checks Onesetup's format rules for every agent and confirms each agent's official documentation and schemas are still where they were, so a moved or changed format gets noticed early. |

### 2. Switch agents without losing your place

| Feature | What you get |
| :--- | :--- |
| **One-command switch** | `onesetup switch codex` captures the latest session, syncs Codex's setup, and opens it in the same project. |
| **Rich handoff note** | Your latest request, earlier requirements that still apply, the agent's answers, open to-do items, and every file changed, whether by an edit or by a command. |
| **Reads 7 agents' history** | Continue from Claude Code, Codex, Copilot CLI, Gemini CLI, Cursor, Hermes, or Antigravity. |
| **Opens 10 agents** | Continue in Claude Code, Codex, Copilot, Devin, Gemini CLI, Hermes, Cursor, Antigravity, OpenCode, or OpenClaw. `--app` opens the Claude, Codex, Hermes, or Antigravity desktop app instead. |
| **Pick any session** | `onesetup handoff sessions` lists earlier sessions; continue any of them with `--session <id>`. |
| **Always ready** | `onesetup handoff auto on` refreshes the note after every answer in Claude Code and Codex, so it's ready the moment you hit a limit. |
| **Secrets stripped** | Known key and token formats are removed from the note, and the note is saved where Git ignores it. |
| **Write it yourself** | `onesetup handoff init` when you want to write the note by hand; `handoff archive` files it away when the work is done. |

### 3. Shared memory that stays in step

| Feature | What you get |
| :--- | :--- |
| **Two-way memory merge** | What Hermes, OpenClaw, Gemini, or Claude Code learns is shared with the others through `~/.agents/memory/MEMORY.md`. A deletion in one is a deletion everywhere. |
| **Background watcher** | `onesetup watch` syncs the moment an agent's memory or your setup changes. Run it in the background, start it at login, and follow several repositories. |
| **Safe upgrades** | The watcher records its version. Updating Onesetup restarts an older watcher automatically, and an older one can never downgrade your setup. |
| **Memory overview** | `onesetup memory` shows every agent's memory and whether it is in step. |

### 4. Spend fewer tokens

| Feature | What you get |
| :--- | :--- |
| **Shorter command output** | Long output from Git, test runners, build tools, linters, containers, and cloud CLIs is trimmed before it fills your agent's context, using [RTK OSS](./docs/context.md). On by default for Claude Code, Codex, Cursor, Antigravity, and GitHub Copilot. |
| **Smarter tool results** | Claude Code gets previews of long logs and folded repeated lines in MCP results, and errors and warnings always pass through. |
| **Your choice of what to trim** | Turn any part or any of 7 command groups on or off: `onesetup context disable tests`. |
| **Savings you can see** | Seven days of savings per agent on desktop **Home**, with Codex's real token usage shown separately. |
| **Safe by design** | Commands with pipes, redirects, or machine-readable output (`--json`) are never rewritten, and your Claude Code deny rules always win. |

### 5. Safety you don't have to think about

| Feature | What you get |
| :--- | :--- |
| **Never loses your content** | Onesetup only changes what it created. Anything else in the way is reported as a **conflict** and left alone, unless you pass `--adopt` (which backs it up first). |
| **All or nothing** | Every sync is planned completely before anything is written, and rolled back if any write fails. |
| **Preview everything** | `--dry-run` and `--diff` show every change, with credentials blanked out, and write nothing. |
| **Undo anything** | Every sync is backed up. `onesetup restore` puts back a sync, an init, or even an earlier restore. |
| **Lossless editing** | Comments, ordering, and settings Onesetup doesn't know about survive in JSONC, TOML, and YAML files. |
| **Security audit** | `onesetup audit` finds leaked keys, risky MCP servers, unsafe hooks, approval-bypassing settings, and hidden text across every agent's config. |
| **Team drift check** | `onesetup check` in CI fails when an agent's files no longer match the shared setup. |
| **Untrusted repos stay contained** | Names and paths from a repository's `.agents/` are validated, and nothing is written outside the repository. |

### 6. A desktop app for all of it

| Page | What it does |
| :--- | :--- |
| **Home** | Whether your agents are up to date, what each one gets, conflicts with side-by-side file locations and one-click Markdown merge, context savings, and the terminal command installer. |
| **Continue work** | Pick a session and the next agent, edit the handoff note, and review the exact setup changes before it starts. |
| **Instructions** | Edit `AGENTS.md` and preview exactly what each agent receives, with a warning marker on any agent that needs attention. |
| **Memory & soul** | Edit your soul, identity, user, and tools documents; choose which agents share memory; run the background watcher. |
| **Skills**, **MCP servers**, **Hooks & subagents** | Create, edit, toggle, and delete, for all projects or for one. A project also shows what it inherits from your global setup. |
| **Security check** | The full audit, in plain English. |
| **Undo & backups** | Browse every backup, read any file in it, and restore all of it or a single file. |

The app updates by itself: when the background watcher, the CLI, or your editor changes a file, the window shows it within a moment, and it never overwrites text you are typing. It has light and dark themes, works with the keyboard and screen readers, and follows Electron's security recommendations: the page is sandboxed, isolated from Node.js, and cannot navigate away or open pop-ups.

### 7. Use it from code

Every command is also a typed function: `import { runSync, runSwitch } from 'onesetup'`. See [using Onesetup as a library](./docs/library.md).

## Continue a task in another agent

Claude Code ran out of usage halfway through a task? Open a terminal in that project and run:

```bash
onesetup switch codex --dry-run   # 1. preview: shows the note, changes nothing
onesetup switch codex             # 2. do it: writes the note, syncs Codex, opens Codex
```

**What happens:** Onesetup reads your most recent session from the other agents' local history, writes a handoff note, updates Codex's setup if you have one, and starts Codex in the same project. You don't need to set up syncing first.

**Is it safe?** The note is built only from files on your computer, known password and key formats are blanked out, and the note is saved where Git ignores it.

[![Watch the narrated CLI handoff demo](./docs/assets/cli-handoff.png)](./docs/assets/cli-handoff.mp4)

[Watch the CLI handoff demo (MP4)](./docs/assets/cli-handoff.mp4): list earlier sessions, prepare a note with `--no-open`, and review it before starting Codex.

In the desktop app: open **Continue work**, pick the session and the next agent, click **Preview**, check the note, and confirm. Full details in the [handoff guide](./docs/handoff.md).

## Share one setup across agents

### Step 1: Choose a scope

Use one or both. A project gets your global setup **and** its own.

| Scope | Where you edit | Who it affects |
| :--- | :--- | :--- |
| **Global** | `~/.agents/` in your home folder | You, in every project on this computer |
| **Workspace** | `AGENTS.md` and `.agents/` in a repository | Everyone who works on that repository |

### Step 2: Create, preview, apply

```bash
onesetup init --scope workspace           # create .agents/, importing what the repo already has
onesetup sync --scope workspace --diff    # preview every change
onesetup sync --scope workspace           # apply it
```

For your personal setup: `onesetup init --scope global --import`, then the same `sync` commands with `global`.

### Step 3: Put things where they belong

| You want to add… | Put it in |
| :--- | :--- |
| Instructions for every agent | `AGENTS.md` |
| Instructions for some files only | `.agents/rules/<name>.md` |
| A separate instructions document | `.agents/<name>.md` |
| Skills | `.agents/skills/<name>/SKILL.md` |
| MCP servers | `.agents/mcp.json` |
| Slash commands | `.agents/commands/<name>.md` |
| Allow / ask / deny rules | `.agents/permissions.json` |
| Hooks | `.agents/hooks.manifest.json` and `.agents/hooks/` |
| Subagents | `.agents/subagents/<name>.md` |
| Who your agents are, and who you are (global only) | `~/.agents/SOUL.md`, `IDENTITY.md`, `USER.md`, `TOOLS.md` |
| Shared memory (global only) | `~/.agents/memory/MEMORY.md` |

To send something to some agents only, add `targets: [claude-code, codex]` or `excludeTargets: [cursor]` to a file's frontmatter, or wrap text inside an instructions file:

```markdown
<!-- onesetup:only claude-code,codex -->
Only Claude Code and Codex see this.
<!-- onesetup:end-only -->
```

`onesetup:exclude` … `onesetup:end-exclude` does the opposite.

### Conflicts

If one of your own files is where Onesetup wants to write, it stops, leaves the file alone, and tells you. In the desktop app, **Home** shows both file locations and how to resolve each conflict, and **Merge and sync** folds plain Markdown into the shared file for you (with a backup). On the command line, `sync --adopt` replaces the file after backing it up.

### For teams

Commit `AGENTS.md`, `.agents/`, and the generated agent files. Add `onesetup check --scope workspace` to CI so drift never sneaks in.

Details: [configuration reference](./docs/architecture.md) · [hooks guide](./docs/hooks.md) · [per-agent formats](./docs/clients.md)

## Every command

Add `--dry-run` or `--diff` to any command that writes, to preview it first.

| Command | What it does |
| :--- | :--- |
| `onesetup switch <agent>` | Hand the current task to another agent and open it |
| `onesetup handoff status \| sessions \| capture \| init \| archive` | Show, list, capture, write, or archive the handoff note |
| `onesetup handoff auto on \| off` | Keep the note updated after every answer |
| `onesetup init` | Create `~/.agents/` or a repository's `.agents/`, importing what's already there |
| `onesetup sync` | Write your setup to every agent (also the default command) |
| `onesetup check` | Fail if any agent is out of sync, without changing anything |
| `onesetup restore [--list] [--id <backup>]` | Undo a sync, init, or restore |
| `onesetup doctor` | Find broken config files and skill links |
| `onesetup detect` | List installed agents and where their config lives |
| `onesetup audit` | Find leaked keys, risky MCP servers and hooks, and approval bypasses |
| `onesetup skills add \| list \| update` | Bring in skills from other Git repositories |
| `onesetup plugins list \| import` | Bring in Claude Code plugins for every agent |
| `onesetup watch [start \| stop \| status \| enable \| disable \| add \| remove]` | Run the background watcher |
| `onesetup memory` | Show every agent's memory and whether it is in step |
| `onesetup context on \| off \| status \| enable \| disable` | Control token-saving output trimming |
| `onesetup adoption status \| on \| off` | Control anonymous usage counts |

Every option is in the [command reference](./docs/commands.md).

## Supported agents

| Agent | Instructions | Skills | MCP servers | Hooks & subagents | Continue work |
| :--- | :---: | :---: | :---: | :---: | :--- |
| Claude Code | ✓ | ✓ | ✓ | ✓ | from and to |
| Codex | ✓ | ✓ | ✓ | ✓ | from and to |
| Cursor | ✓ | ✓ | ✓ | ✓ | from and to |
| Antigravity | ✓ | ✓ | ✓ | ✓ | from and to |
| GitHub Copilot | ✓ | ✓ | ✓ | ✓ | from and to |
| Hermes | ✓ | ✓ | ✓ | | from and to |
| Devin | ✓ | ✓ | ✓ | | to |
| OpenCode | ✓ | ✓ | ✓ | | to |
| OpenClaw | ✓ | ✓ | ✓ | | to |
| Claude Desktop | | | ✓ | | to (the Claude app, with `--app`) |
| Gemini CLI (legacy) | ✓ | | ✓ | | from and to |
| Windsurf (legacy) | ✓ | | ✓ | | |

Slash commands, scoped rules, and permissions reach the agents listed in the [client reference](./docs/clients.md#slash-commands-scoped-rules-and-permissions). Legacy agents keep working for existing setups; their vendors have moved most users to newer products.

Exact files, scopes, and formats per agent: [client reference](./docs/clients.md).

## Privacy

Your code, instructions, and sessions never leave your computer. Onesetup sends only anonymous usage counts, which you can turn off with `onesetup adoption off`, **Home → Usage reporting**, or `DO_NOT_TRACK=1`; nothing is sent in CI. [What is sent, exactly](./docs/adoption.md).

## More help

- [Troubleshooting](./docs/troubleshooting.md) and [FAQ](./docs/faq.md)
- [How Onesetup works](./docs/how-it-works.md) and [how it compares to other tools](./docs/comparison.md)
- [Benchmarks](./benchmark/README.md) and [context savings](./docs/context.md)
- [Contributing](./CONTRIBUTING.md), [reporting a vulnerability](./SECURITY.md), and the [MIT license](./LICENSE)
