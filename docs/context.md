# Automatic context optimization

Global npm installs and the desktop app's **Install command** turn on context
optimization and local savings tracking for detected Claude Code, Codex,
Cursor, Antigravity, and GitHub Copilot installations. The hooks need Node.js
20 or later on the agent's PATH.
If npm skips install scripts, a command such as `onesetup context status`
completes setup on first use. If a client config prevents registration, a later
global CLI invocation retries that client. Local dependency installs and `npx`
skip automatic setup.

```sh
onesetup context status
```

Restart any running agents after setup. In Codex, run `/hooks` to review and
trust the Onesetup hooks (or click **Open Codex to approve** in the desktop app).
If you install another supported agent later, run
`onesetup context on` to register hooks for detected supported agents. Your
global sync targets still control which agents receive shared configuration. Use
`onesetup context on --clients claude-code,codex,cursor,antigravity,copilot` to
select agents explicitly. `--diff` previews local changes without downloading
RTK OSS.

| Client | Shell filtering | Native tool results | Hook reference |
| --- | --- | --- | --- |
| Claude Code | Plain commands (and a single leading `cd <dir> &&`) from every group below, in Bash or PowerShell | Long `.log` reads and repetitive plain-text MCP results | [Claude Code hooks](https://code.claude.com/docs/en/hooks) |
| Codex | Read-only Git display commands in `Bash`, `exec_command`, or `shell` (including a single leading `cd <dir> &&` on POSIX) | — | [Codex hooks and trust](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks) |
| Cursor | Read-only Git display commands in the Shell tool through `preToolUse` | — | [Cursor hooks](https://cursor.com/docs/agent/hooks) |
| Antigravity | Read-only Git display commands in `run_command` through `PreToolUse` (`overwrite.CommandLine`) | — | Antigravity hooks |
| GitHub Copilot | Read-only Git display commands in `bash`, `powershell`, `shell`, or `run_in_terminal` through `preToolUse` (`modifiedArgs`) | — | [GitHub Copilot hooks](https://docs.github.com/en/copilot) |

## What gets shortened

RTK OSS knows how to shorten the output of many tools. Onesetup groups them so
you can switch each group on or off on its own.

| Group | Name | Commands |
| --- | --- | --- |
| Git | `git` | `git status`, `diff`, `log`, `show`, `branch`, and the other Git commands RTK supports |
| GitHub and GitLab | `github` | `gh` and `glab`, such as `gh pr list` |
| Files and search | `files` | `ls`, `tree`, `cat`, `head`, `tail`, `find`, `grep`, `rg`, `wc`, and `diff`. Not available on Windows, because RTK runs the real Unix tools |
| Test runners | `tests` | `jest`, `vitest`, `pytest`, `playwright`, `ctest`, `rspec`, `phpunit`, and `pest` |
| Build and package tools | `build` | `tsc`, `next`, `npm run`, `pnpm`, `bun`, `cargo`, `go`, `dotnet`, `mvn`, `gradlew`, `pip`, and `uv`, including their `test` commands |
| Linters and formatters | `lint` | `eslint`, `prettier`, `ruff`, `mypy`, `golangci-lint`, `rubocop`, and `phpstan` |
| Containers, cloud and network | `infra` | `docker`, `kubectl`, `aws`, `psql`, `curl`, and `wget` |

For each plain command that Claude Code is about to run, Onesetup asks RTK how
it would rewrite it. RTK checks your Claude Code permission rules first. A deny
rule means no rewrite. An allow rule that covers the command lets it run without
a prompt, and anything else is left to Claude Code, which asks as it would
have. a command is never rewritten when it has a pipe, a redirect, shell chaining
(other than one plain leading `cd <dir> &&` on POSIX shells, which is never
auto-allowed for Claude Code), a variable, a glob, a backslash, or any other
shell syntax, or when a flag asks for output a program will read, such as
`--json`, `--porcelain`, `--format`, or `-o json`. `find -delete` and `-exec`,
and `rg --pre`, are also left alone. A quoted word is kept exactly, so
`grep "two words" src` still works.

Onesetup can't confirm that Codex, Cursor, Antigravity, and GitHub Copilot ask
you before running a rewritten command, so they get only the Git display
commands below. These only read the repository.

The Git display commands are plain `git status`, `git diff`, `git diff --stat`,
and `git log --oneline` with an optional count from `-1` to `-99`.
Use `git --no-pager diff` when you want the original diff output.
Agent permission rules still apply, and a client may ask for confirmation
on the rewritten command. Claude Code auto mode receives the original command
unless you opt in with `auto-mode`.
If a client already has a user-level RTK rewrite hook, Onesetup skips registering
its shell hook for that client.

## Turn parts and groups on or off

```sh
onesetup context disable tests build     # stop shortening test and build output
onesetup context enable tests            # shorten test output again
onesetup context disable native          # keep log previews and MCP folding off
onesetup context enable auto-mode        # allow shell rewrites in Claude Code auto mode
onesetup context disable codex           # remove Onesetup context hooks from Codex
onesetup context disable commands        # turn every command group off
onesetup context status                  # see what is on
```

The names are `shell`, `native`, `metrics`, `auto-mode`, the agent IDs
(`claude-code`, `codex`, `cursor`, `antigravity`, `copilot`), and the group
names above.
`commands` stands for every group. A group change is read the next time an agent
runs a command, so nothing needs a restart. Turning `auto-mode` on or off
applies on the next Claude Code command (without returning an `allow` override
to Claude Code's auto-mode classifier, which may still reject rewritten
commands). Turning `shell`, `native`, `metrics`, or an agent on or off updates
the agents' hooks, so restart affected agents afterwards.
Add `--diff` to preview. In the desktop app, **Shorter tool output** on Home has the
same switches, plus an **Install shell backend** button when RTK is missing, an
**Enable hooks in Codex** button if `[features] hooks = false` is set in Codex's
config, and a Codex `/hooks` approval indicator with **Open Codex to approve**,
**Copy /hooks**, and **Check approval** actions. The desktop window watches
`~/.codex/config.toml` and refreshes automatically once you approve `/hooks`.

Claude Code log previews apply to whole-file reads. Use a Read offset and limit
to get the original lines. A log passes through if its omitted section contains
recognized warning or error markers. MCP folding replaces runs of adjacent
identical lines with a single line and a repeat count. Structured and mixed-content
results pass through. Onesetup processes these results locally and saves only
counts.

## Configure or disable

Onesetup stores the settings in the user-level `~/.agents/context.json`.
The defaults after enabling are equivalent to:

```json
{
  "enabled": true,
  "shell": true,
  "native": true,
  "metrics": true,
  "autoMode": false,
  "clients": { "claude-code": true, "codex": true, "cursor": true, "antigravity": true, "copilot": true },
  "minBytes": 8192,
  "logPreviewLines": 80,
  "commands": { "git": true, "github": true, "files": true, "tests": true, "build": true, "lint": true, "infra": true }
}
```

You can edit the file or use `onesetup context enable|disable`. A group or agent
left out of `commands` or `clients` is on, and `autoMode` defaults to `false`.
Change `shell` or `native` to turn off one reducer. The minimum accepted
`minBytes` is 4096 and the minimum preview length is 20 lines. Run
`onesetup context on` to refresh the registered hooks after changing
these settings. Use `ONESETUP_CONTEXT_DISABLE=1` in an agent's environment to
bypass the Onesetup hooks for that session or skip automatic setup during a global
install. `onesetup context off` saves your preference across upgrades and
reinstalls and removes managed hook entries. If a client config is unreadable,
the remaining entries stay inactive and Onesetup reports that it could not
remove them. Use `onesetup context on` to enable optimization again or repair the
setup after a download failure. Regular sync warns about invalid context
settings and preserves the context hook entries while it applies other changes.

## View savings in the desktop app

Open **Home** under **All projects** to see the last seven days of tool output
removed by agent. Onesetup measures the bytes removed from native results and
estimates one input token per four bytes. Shell estimates come from RTK OSS
(including oversized outputs over RTK's ~30k-character headline cap, read from
`rtk gain --daily --history --format json` without double-counting) and require
write access to its local tracking database. The **Provider-reported usage**
section shows input, cached input, and output tokens for completed Codex
requests that report counts to the trusted `PostModelRequest` hook.
[Codex model-request hooks](https://learn.chatgpt.com/docs/hooks#premodelrequest-and-postmodelrequest)

For an existing optimizer setup, run `onesetup context on` again to update the
hooks. Onesetup keeps its counters and per-agent RTK tracking databases under
`~/.agents/.state/context/savings/`. Set `metrics` to `false` to pause collection
for the desktop panel while continuing to shorten tool output. RTK can still
write its own local command history while shell filtering is enabled. Set
`shell` to `false` to stop Onesetup from running RTK, or use
`onesetup context off` to turn off all Onesetup context hooks. Existing records
remain available on disk.
[RTK logging and configuration](https://github.com/rtk-ai/rtk/blob/v1.3.0/docs/usage/FEATURES.md#configuration)

## Shell backend

Onesetup downloads a pinned RTK OSS archive from GitHub, verifies its SHA-256,
and extracts it with the system `tar` command. It keeps the executable and its
Apache-2.0 license under `~/.agents/.state/context/` so you can re-enable it later.
The pinned builds cover Windows x64, macOS arm64 and x64, and Linux arm64 and x64.
Automatic setup can still enable Claude Code's native result filtering if the RTK
download fails or the platform has no pinned build.
[RTK OSS release](https://github.com/rtk-ai/rtk/releases/tag/v1.3.0)

RTK can keep a local copy of full command output for its recall feature. Set
`RTK_RECALL=0` in the agent's environment to disable recall saving.
[RTK recall behavior](https://github.com/rtk-ai/rtk/blob/v1.3.0/docs/usage/FEATURES.md#recall-system)
