# Security check

```bash
onesetup audit                      # your global setup and this repository
onesetup audit --scope workspace    # only this repository, for example in CI
```

It reads the files that Onesetup knows about, including the ones it did not write, for all ten clients. The same problem in several files is reported once. Nothing is changed, and the values it finds are never printed.

| Severity | What it finds |
| :--- | :--- |
| High | Credentials in a file that git can commit |
| High | MCP servers and hooks that pipe a download into a shell, or run an encoded script |
| High | Invisible or reversed text in instructions, skills, and subagents |
| High | Claude Code or Codex set to run everything without asking (for Codex: without a sandbox as well) |
| High | A repository that changes where Claude Code sends your conversations and API key |
| High or medium | Remote MCP servers over plain HTTP. High when headers are sent along |
| Medium | Credentials in files outside git, such as `~/.claude.json` |
| Medium | Servers that may use every tool without asking, or reach your whole disk |
| Medium | Permission to run any shell command, no Codex sandbox, or automatic approval of every repository's MCP servers |
| Medium | Hooks that send data to another machine |
| Low | Servers started with `npx`, `uvx`, and similar without a fixed version |

The command exits with 1 if there is a high finding. Files that cannot be read are listed as not checked.

## What it does not do

It looks for common mistakes in configuration. It does not inspect the code of MCP servers or judge what a skill tells an agent to do, and it cannot recognize every credential. A clean result does not prove that a setup is safe.
