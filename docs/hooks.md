# Hooks

Onesetup ships two portable Node.js hook scripts, `guard-dangerous-git.mjs` and `session-memory-inject.mjs`. A third, `auto-capture.mjs`, is added by [`onesetup handoff auto on`](./handoff.md#automatic-capture). Each detects which client called it and answers in that client's format.

Context optimization adds user-level hooks for supported agents. The table below
describes the Git guardrail. See [context optimization](./context.md) for the
optimizer's hooks, support, and settings.

## Before a shell command

| Client | Registered as | Input | To allow | To block |
| :--- | :--- | :--- | :--- | :--- |
| Antigravity | `PreToolUse`, matcher `run_command` | `{ hookEventName, toolCall: { name, args: { CommandLine } } }` | `{"decision":"allow"}`, exit `0` | `{"decision":"deny","reason":"..."}`, exit `0` |
| Claude Code | `PreToolUse`, matcher `Bash\|PowerShell` | `{ tool_input: { command } }` | no output, exit `0` | message on stderr, exit `2` |
| Codex | `PreToolUse`, matcher `Bash` | `{ tool_input: { command } }` | no output, exit `0` | message on stderr, exit `2` |
| Cursor | `beforeShellExecution` | `{ hook_event_name, command }` | `{}`, exit `0` | `{"permission":"deny","user_message":"...","agent_message":"..."}`, exit `0` |

> [!IMPORTANT]
> Antigravity requires the `decision` field. It treats `{}` as a denial without a reason, so a hook must always print `{"decision":"allow"}` to allow a command.

## At the start of a session

| Client | No active handoff | Active handoff |
| :--- | :--- | :--- |
| Antigravity | `{}` | `{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}` |
| Claude Code, Codex | no output | plain text on stdout |
| Cursor | `{}` | `{"additional_context":"..."}` |

All of these exit with `0`. The script ignores headings, comments, and empty fields when it decides whether a handoff is active, so an unused template adds nothing to a session.

## After an answer

`auto-capture.mjs` is registered as `Stop` for Claude Code and Codex only. It starts `onesetup handoff capture --auto` in the background, prints `{}`, and exits with `0`, so the agent does not wait for it.

## Where hooks run

Antigravity runs a repository's hooks from `.agents/`, while the other clients run them from the repository root. Onesetup writes `node ./hooks/<script>.mjs` for Antigravity and `node .agents/hooks/<script>.mjs` for the others. Global hooks use an absolute path.

## The git guardrail

`guard-dangerous-git.mjs` blocks commands that destroy work which git cannot bring back:

- Force pushes: `--force`, `-f`, `--force-with-lease`, `--mirror`, and `+branch` refspecs
- Deleting a branch or tag on the remote, with `--delete` or `:branch`
- `git reset --hard`
- `git stash clear`
- `git clean -f`, except as a dry run
- `git branch -D`, or `-d` together with `--force`
- `git checkout --force` and `git switch --discard-changes`
- `git checkout .`, `git restore .`, and other spellings of the whole working tree
- Recursive deletion of a filesystem root or anyone's home directory, also when its full path is written out, with `rm`, `Remove-Item`, `rmdir`, or `del`

It splits the command into words instead of searching the text. It therefore sees through `git -C dir`, `sudo`, `timeout 5`, `bash -c "..."`, and `$(...)`, and does not react to a commit message that only mentions one of these commands. Discarding a single file, such as `git checkout -- src/app.ts`, is allowed.

> [!WARNING]
> This is a seatbelt against accidents, not a sandbox. Commands inside a script file, an alias, or a variable are not detected. Use your client's permission settings for enforcement.

## Adding your own

Edit a script in `.agents/hooks/`, or add another one and register it in `.agents/hooks.manifest.json`. Then run `onesetup sync`. A hook goes to every client that supports its event, unless you list some in `targets`.

The scripts in `.agents/hooks/` are yours after `init`, so a newer Onesetup does not update them. To update them, copy the two `.mjs` files from Onesetup's `templates/` folder. `onesetup init --force` also resets them, but it resets `AGENTS.md` and the other canonical files to the templates as well, after saving a backup.

## Trying a hook

```bash
# Antigravity format: prints {"decision":"allow"}
echo '{"hookEventName":"PreToolUse","toolCall":{"name":"run_command","args":{"CommandLine":"git status"}}}' | node ~/.agents/hooks/guard-dangerous-git.mjs

# Claude Code and Codex format: prints a message and exits with 2
echo '{"tool_input":{"command":"git push --force"}}' | node ~/.agents/hooks/guard-dangerous-git.mjs
```
