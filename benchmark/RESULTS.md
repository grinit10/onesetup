# Benchmark results

Run on 2026-12-11 with Node.js v24.24.0 on linux. The scenarios were chosen by the Onesetup project. See [how it works and its limits](./README.md).

## Keeping your configuration

| Scenario | onesetup 0.1.0 | ruler 0.3.46 | rulesync 46.0.0 |
| :--- | :--- | :--- | :--- |
| Hand-written CLAUDE.md still reaches Claude Code | ✅ | ⚠️ only in a backup file | ✅ |
| An MCP server added by hand later is kept | ✅ | ✅ | ❌ |
| A different server with the same name is not overwritten | ✅ | ❌ | ❌ |
| Comments and other settings in Codex config.toml are kept | ✅ | ⚠️ settings yes, comments no | ⚠️ settings yes, comments no |
| Comments in Cursor mcp.json are kept | ✅ | ⚠️ kept, but the sync stops at this file | ⚠️ kept, but the sync stops at this file |
| A broken file stops the sync before anything is written | ✅ | ❌ | ✅ |
| A preview writes nothing | ✅ | ✅ | ✅ |
| Undo restores every file byte for byte | ✅ | ✅ | ⚠️ no undo command |
| A second sync changes nothing | ✅ | ✅ | ✅ |

- **ruler**: It has no import command, so its own rules are added next to the existing `CLAUDE.md`.
- **rulesync**: It has options that keep what it did not write, for instruction files and for Codex MCP servers. They are off by default, and the defaults are tested here. The [existing repositories](./EXISTING.md) are tested with both.

## Handing over a session

| Scenario | onesetup 0.1.0 | continues 4.1.1 |
| :--- | :--- | :--- |
| The latest request is passed on | ✅ | ✅ |
| Where the agent stopped is passed on | ✅ | ✅ |
| Requirements from earlier requests are passed on | ✅ | ✅ |
| Earlier answers of the agent are passed on | ✅ | ✅ |
| Open to-do items are passed on | ✅ | ❌ |
| A file the agent edited is named | ✅ | ✅ |
| A file changed by a command is named | ✅ | ❌ |
| A token in the conversation is removed | ✅ | ❌ |
| Git ignores the note | ✅ | ❌ |
| The original session is not changed | ✅ | ✅ |
| It also works from a Codex session | ✅ | ✅ |
