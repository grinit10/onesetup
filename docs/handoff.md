# Cross-Agent Handoff & Shared Memory

Continue unfinished work in another agent without explaining it again.

## Switch in one command

```bash
onesetup switch codex
```

| Option | Effect |
| :--- | :--- |
| `--from <client>` | Use the latest session of `claude-code`, `codex`, `copilot`, `gemini-cli`, `cursor`, `hermes`, or `antigravity`. By default Onesetup takes the most recent one from a *different* client than the one it opens. |
| `--session <id>` | Continue an earlier session instead of the latest one. `onesetup handoff sessions` lists the ids, and the first few characters are enough. |
| `--no-sync` | Do not touch the client's configuration. |
| `--no-open` | Prepare everything, and print the command that continues. |
| `--dry-run` | Show the note and what would happen. Nothing is written or started. |
| `--diff` | Like `--dry-run`, with every configuration change as a diff. Credentials are redacted. |

| Opens | With the work |
| :--- | :--- |
| `claude-code`, `codex`, `copilot`, `devin`, `gemini-cli` | It starts on the work right away. |
| `cursor`, `antigravity`, `opencode` | It opens, and Onesetup prints what to ask it. These clients have no documented way to open with a task. |

### What happened to the setup

The client's configuration is synced before it opens. The result is reported separately for your global setup and the repository:

| Status | Meaning |
| :--- | :--- |
| applied | Changes were written. A dry run says "would apply". |
| already matched | There was nothing to change. |
| conflict | Some content was left alone because Onesetup did not create it. Everything else was synced. |
| skipped | Nothing was synced, with the reason. For example, the repository does not use Onesetup. |
| failed | Nothing was changed, with the reason. The handoff continues without it. |

### Pick another session

```bash
onesetup handoff sessions          # the latest sessions in this repository
onesetup switch codex --session 3f2a
```

Only sessions from the folder you are in count, including its subfolders. Other git worktrees of the same repository, and repositories inside this one, have their own list. A note from a session you picked stays until there is newer work.

Details worth knowing:
- The client gets a fixed sentence that points to the note. Text from your session never ends up on a command line.
- A note written by you or an agent is used instead of a capture, unless the session went on for more than 15 minutes after it.
- Only the client you open is synced, and only where your setup includes it.
- A repository does not have to use Onesetup. The only thing added to it is the note, which git ignores.
- An agent that runs this command gets the next command to pass on to you, because it cannot give away its terminal.

The desktop app has the same options under **Continue work**. There you can also [review the handoff](./desktop.md#reviewing-a-handoff) and edit the note before the next agent starts.

## Automatic capture

```bash
onesetup handoff auto on
onesetup sync --scope global
```

Claude Code and Codex then refresh the note after every answer, in every git repository you use them in. A limit can also cut a session off halfway, so the note is refreshed once more when the next agent starts. That agent receives it by itself if it has [session hooks](./hooks.md#at-the-start-of-a-session).

- It is off until you turn it on, and it is a personal setting: a repository cannot turn it on for you.
- A note that you wrote or edited is never replaced. Run `onesetup handoff capture` to replace it; the old one is archived.
- The agent that did the work does not get its own automatic note back, and notes older than a day are not passed on.
- It needs the `onesetup` command on your PATH.
- Codex skips new hooks until you approve them. Run `/hooks` in Codex once after syncing.

`onesetup handoff auto` shows whether it is on and what stands in its way. `onesetup handoff auto off` stops it immediately.

---

## Memory Layers

| File | Scope | Committed? | Purpose |
| :--- | :--- | :---: | :--- |
| `~/.agents/memory/MEMORY.md` | Global | No | Durable machine-wide preferences, OS/shell conventions, active projects. |
| `~/.agents/memory/active-context.md` | Global | No | Cross-repo notes injected into `SessionStart` when non-empty. |
| `~/.agents/memory/handoffs/*.md` | Global | No | Long-term archive created by `onesetup handoff archive`. |
| `.agents/memory/DECISIONS.md` | Workspace | **Yes** | Team-wide architectural and agentic decisions. |
| `.agents/memory/local/HANDOFF.md` | Workspace | No (gitignored) | Active work-in-progress handoff injected automatically on `SessionStart`. |
| `.agents/memory/local/SESSION_LOG.md` | Workspace | No (gitignored) | Append-only chronological log of agent sessions. |

---

## Step by Step

### 1. Leaving an Agent

#### Capture the session
```bash
onesetup handoff capture                      # the most recent session in this repository
onesetup handoff capture --from claude-code   # or pick one
onesetup handoff capture --session 3f2a       # or an earlier session
onesetup handoff capture --dry-run            # print the note without saving it
```
The desktop app has the same option: **Continue work → Read or edit the notes yourself → Write note**.

This works even when the agent can no longer answer, for example after reaching a usage limit. The note contains:
- the latest request, and the message it was answering when the request is short or unfinished
- the final answer, or the last few progress updates if the agent was interrupted
- open to-do items, files the agent edited with its editing tools, and `git status`
- the first request and the last few, each with a short excerpt of the answer

Nothing is summarized by a model: the text is quoted from the session and shortened.

**Where it looks.** Onesetup reads these files on your machine. It never changes them or sends them anywhere.

| Client | Sessions | Other location |
| :--- | :--- | :--- |
| Claude Code | `~/.claude/projects/` | `$CLAUDE_CONFIG_DIR` |
| Codex | `~/.codex/sessions/` | `$CODEX_HOME` |
| Copilot CLI | `~/.copilot/session-state/` | `$COPILOT_HOME` |
| Gemini CLI | `~/.gemini/tmp/<project>/chats/` | `$GEMINI_CLI_HOME` |
| Cursor | `~/.cursor/projects/<project>/agent-transcripts/` | |
| Hermes | `state.db` in the Hermes home | `$HERMES_HOME` |
| Antigravity | `~/.gemini/antigravity/conversations/` | |

**Privacy.** The agent you continue in reads the note, so its provider sees what is in it. The note is kept out of git, and private keys, common token formats, and values labelled as passwords or tokens are removed. A secret in an ordinary sentence cannot be recognized, so read the note before sharing it.

**Limits.** These session files are private formats that can change in any release. Codex compresses older sessions, which Onesetup can read on Node.js 22.15 or later. Cursor's format is not documented, and its messages have no time, so Onesetup uses the time the file was last changed. Antigravity's format is not documented either: Onesetup reads your requests, its replies, its to-do list, and the files it edited, and needs Node.js 22.5 or later to open them. Newer versions of Copilot CLI keep to-do items in a database, which is not read.

#### Or write it yourself
Scaffold a template pre-filled with your current git branch and recent commits:
```bash
onesetup handoff init
```
Fill in:
- **Goal**: 1–2 sentence objective
- **Completed**: Verified facts only (files changed, tests/builds run)
- **Remaining / Next Steps**: Ordered concrete actions
- **Key Files**: Exact paths
- **Open Risks / Blockers**: Any failing check or pending decision

If a note is in use, `init` and `capture` archive it first. Captured notes that nobody edited are simply replaced, because they can be captured again.

### 2. Resuming in Another Agent
When you open the repo in Antigravity, Claude Code, Codex, or Cursor:
- The `SessionStart` hook (`session-memory-inject.mjs`) automatically reads `.agents/memory/local/HANDOFF.md` (capped at 5,000 characters) and `~/.agents/memory/active-context.md` (capped at 600 chars) and injects them into the new session.
- The `agent-handoff` skill instructs the agent to also check `.agents/memory/DECISIONS.md` and run `git status -sb`.

### 3. Archiving When Done
```bash
onesetup handoff archive --slug auth-pkce
```
This copies `.agents/memory/local/HANDOFF.md` to `~/.agents/memory/handoffs/<YYYY-MM-DD>-auth-pkce.md` and resets the local `HANDOFF.md` back to an idle template so future sessions start clean. If that name is taken, a number is added to it.
