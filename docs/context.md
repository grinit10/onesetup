# Automatic context optimization

Global npm installs and the desktop app's **Install command** turn on context
optimization and local savings tracking for detected Claude Code, Codex, and
Cursor installations. The hooks need Node.js 20 or later on the agent's PATH.
If npm skips install scripts, a command such as `onesetup context status`
completes setup on first use. If a client config prevents registration, a later
global CLI invocation retries that client. Local dependency installs and `npx`
skip automatic setup.

```sh
onesetup context status
```

Restart any running agents after setup. In Codex, run `/hooks` to review and
trust the Onesetup hooks. If you install another supported agent later, run
`onesetup context on` to register hooks for detected supported agents. Your
global sync targets still control which agents receive shared configuration. Use
`onesetup context on --clients claude-code,codex,cursor` to select agents
explicitly. `--diff` previews local changes without downloading RTK OSS.

| Client | Shell filtering | Native tool results | Hook reference |
| --- | --- | --- | --- |
| Claude Code | Supported Git commands in Bash or PowerShell | Long `.log` reads and repetitive plain-text MCP results | [Claude Code hooks](https://code.claude.com/docs/en/hooks) |
| Codex | Supported Git commands in the Bash tool | — | [Codex hooks and trust](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks) |
| Cursor | Supported Git commands in the Shell tool through `preToolUse` | — | [Cursor hooks](https://cursor.com/docs/agent/hooks) |

The shell filter covers plain `git status`, `git diff`, `git diff --stat`,
and `git log --oneline` with an optional count from `-1` to `-99`. Compound
commands, redirected output, and machine-readable Git flags pass through.
Use `git --no-pager diff` when you want the original diff output.
Agent permission rules still apply, and a client may ask for confirmation
on the rewritten command. Claude Code auto mode receives the original command.
If a client already has a user-level RTK rewrite hook, Onesetup skips registering
its shell hook for that client.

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
  "minBytes": 8192,
  "logPreviewLines": 80
}
```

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
estimates one input token per four bytes. Shell estimates come from RTK OSS and
require write access to its local tracking database. The **Provider-reported
usage** section shows input, cached input, and output tokens for completed Codex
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
