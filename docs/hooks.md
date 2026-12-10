# Cross-Agent Hook Contract

`braid` ships portable Node `.mjs` hook scripts that inspect `stdin` at runtime and speak each host's exact protocol.

## `PreToolUse` (Shell Guardrail)

| Client | Tool Matcher | Input Payload | Allow Output | Block Output |
| :--- | :--- | :--- | :--- | :--- |
| **Antigravity** | `run_command` | `{ toolCall: { name, args: { CommandLine } }, hookEventName, ... }` | `{"decision":"allow"}` + exit `0` | `{"decision":"deny","reason":"..."}` + exit `0` |
| **Claude Code / Codex** | `Bash` | `{ tool_input: { command }, ... }` | empty + exit `0` | message on `stderr` + exit `2` |

> **Antigravity CWD rule**: Antigravity runs workspace hooks with CWD equal to the directory containing `hooks.json` (`.agents/`), so `.agents/hooks.json` uses `node ./hooks/<script>.mjs`, whereas `.claude/settings.json` and `.codex/hooks.json` run from the repo root and use `node .agents/hooks/<script>.mjs`.

## `SessionStart` (Memory Injection)

| Client | When Idle | When Handoff Present |
| :--- | :--- | :--- |
| **Antigravity** | `{}` + exit `0` | `{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}` + exit `0` |
| **Claude Code / Codex** | empty + exit `0` | Concise plain-text briefing on `stdout` + exit `0` |
