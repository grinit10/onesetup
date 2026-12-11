# Questions and answers

## Does Onesetup send my code or conversations anywhere?

No. It only works with files on your computer. The next agent reads the handoff note like any other file in your repository, so that agent's provider sees it.

## Can a secret end up in the handoff note?

Private keys, common token formats, and values labelled as passwords or tokens are removed, and git ignores the note. A secret in an ordinary sentence cannot be recognized, so read the note before you share it.

## Does it use an AI model or cost credits?

Onesetup itself does not. The agent you continue in uses your plan or credits as usual.

## Do I need a setup in `.agents/` to use `switch`?

No. Without one, `switch` hands over the work and leaves the agent's configuration alone.

## Will it overwrite my `CLAUDE.md`?

Not without keeping what is in it. Setting up a repository first copies it into `AGENTS.md`, and the sync then replaces `CLAUDE.md` with a line that loads that file. A `CLAUDE.md` that was not brought in is reported as a [conflict](./how-it-works.md#conflicts) and left alone.

## Does everyone on my team need Onesetup?

No. The generated files are committed, so each agent reads its own. Two things to know:

- Hooks need Node.js on each computer.
- Claude Code, Cursor, and Copilot get the repository's skills through links that are made on each computer. Teammates who want those run `onesetup sync` once.

## Does it work on Windows, macOS, and Linux?

Yes. On Windows, linking skills does not need administrator rights.

## What does `init` add besides my own files?

You can edit or remove any of these:

- A [git guardrail](./hooks.md#the-git-guardrail) that stops an agent from running commands that destroy work. It prevents accidents and is not a sandbox.
- A session hook that gives a new session the current handoff note.
- A handoff skill, and a code reviewer subagent. The global setup also has an architecture auditor.

## How is it different from Ruler, Rulesync, or continues?

Ruler and Rulesync share configuration between agents, and continues moves sessions. Onesetup does both, but supports fewer agents. The [comparison](./comparison.md) also says when another tool is the better choice.

## How do I remove it?

Do this in order, because the first two steps need the command:

1. If you turned on automatic capture, run `onesetup handoff auto off`.
2. If you want your old configuration back, undo your changes with `onesetup restore`, newest first. `--list` shows them and `--id` picks one. A restore can be undone too, so running it twice without `--id` brings the change back.
3. Run `npm uninstall -g onesetup`.
