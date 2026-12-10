# Cross-Agent Hook Contract

`braid` ships portable Node `.mjs` hook scripts (`templates/guard-dangerous-git.mjs` and `templates/session-memory-inject.mjs`) that inspect `stdin` at runtime, detect which host invoked them, and emit the exact response format expected by that host.

---

## 1. `PreToolUse` Wire Protocol

| Host | Matcher | `stdin` Payload Shape | Allow Response | Deny / Block Response |
| :--- | :--- | :--- | :--- | :--- |
| **Antigravity** | `run_command` | `{ hookEventName: "PreToolUse", toolCall: { name, args: { CommandLine } }, ... }` | stdout `{"decision":"allow"}` + exit `0` | stdout `{"decision":"deny","reason":"..."}` + exit `0` |
| **Claude Code / Codex** | `Bash` | `{ tool_input: { command }, ... }` | empty + exit `0` | message on `stderr` + exit `2` |

> [!IMPORTANT]
> **Antigravity `decision` field is required**: Antigravity parses `PreToolUse` stdout using strict camelCase protojson (`PreToolUseHookResult`). Returning `{}` without `"decision"` causes Antigravity to deny the tool call with an empty reason. Always return `{"decision":"allow"}` when allowing a tool call.

> [!IMPORTANT]
> **Antigravity workspace CWD**: Antigravity runs hook commands with `cwd` set to the folder containing `hooks.json` (`.agents/`), whereas Claude Code and Codex run workspace hooks from the repository root. `braid` automatically emits `node ./hooks/<script>.mjs` in `.agents/hooks.json` and `node .agents/hooks/<script>.mjs` in `.claude/settings.json` and `.codex/hooks.json`.

---

## 2. `SessionStart` Wire Protocol

| Host | When Idle (no active handoff) | When `HANDOFF.md` / `active-context.md` is populated |
| :--- | :--- | :--- |
| **Antigravity** | stdout `{}` + exit `0` | stdout `{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}` + exit `0` |
| **Claude Code / Codex** | empty + exit `0` | Concise plain-text briefing on `stdout` + exit `0` |

`session-memory-inject.mjs` strips Markdown headings, HTML comments, and empty placeholder lines before deciding whether `HANDOFF.md` is active — so an unpopulated template injects zero tokens and never spams new sessions.

---

## 3. Built-in Git Guardrail Patterns

`guard-dangerous-git.mjs` blocks:
- `git push --force` / `-f` / `--force-with-lease`
- `git reset --hard`
- `git clean -f` / `-fd` / `-fdx`
- `git branch -D`
- `git checkout .` / `git checkout -- .` / `git restore .`
- Recursive force deletion (`rm -rf /`, `rm -rf ~`, `rm -rf C:\`)

To add project-specific guardrails, edit `.agents/hooks/guard-dangerous-git.mjs` or add a new script and register it in `.agents/hooks.manifest.json`, then run `braid sync`.

---

## 4. Testing Hooks Locally

```bash
# Test Antigravity allow
echo '{"hookEventName":"PreToolUse","toolCall":{"name":"run_command","args":{"CommandLine":"git status"}}}' | node ~/.agents/hooks/guard-dangerous-git.mjs

# Test Claude/Codex block (exits 2)
echo '{"tool_input":{"command":"git reset --hard HEAD"}}' | node ~/.agents/hooks/guard-dangerous-git.mjs
```
