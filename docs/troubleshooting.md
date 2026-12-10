# Troubleshooting

## Windows: NTFS Junctions vs Symlinks
- `braid` uses NTFS directory junctions (`'junction'`) on `win32` so skill linking works without Administrator privileges or Windows Developer Mode.
- If a pre-existing directory in `~/.claude/skills/` or `~/.codex/skills/` fails to unlink because a running process has a file handle open inside it, close the IDE/CLI, re-run `braid sync`, and check `braid doctor`.

## Windows: Claude Desktop MSIX Config Location
- Microsoft Store / MSIX builds of Claude Desktop store their config in `%LOCALAPPDATA%\Claude-Data\claude_<package-id>\claude_desktop_config.json` rather than `%APPDATA%\Claude\claude_desktop_config.json`.
- `braid` automatically checks `Claude-Data\claude_*` (picking the most recently modified config) before falling back to `%APPDATA%\Claude\`. Run `braid detect` to see the exact path resolved on your machine.

## Antigravity: `PreToolUse` Hook Denies Normal Commands
- Antigravity expects strict protojson containing `"decision": "allow"` for allowed `PreToolUse` calls. Returning `{}` causes Antigravity to treat the response as a denial.
- Ensure you are using `braid` `>=0.1.0` templates (`guard-dangerous-git.mjs`) which emit `{"decision":"allow"}`.

## Codex: Project Hooks Require Trust
- Codex ignores `.codex/hooks.json` inside untrusted repositories until the repo is marked trusted in `~/.codex/config.toml` or approved in the Codex UI.
- Run `codex doctor` to confirm Codex parses `~/.codex/config.toml`, `~/.codex/hooks.json`, and `~/.codex/agents/*.toml` with `0 fail`.

## Restoring a Backup
Every time `braid` modifies an existing file or replaces a directory, it saves a copy under:
- Global: `~/.agents/.backups/<YYYYMMDD-HHMMSS>/`
- Workspace: `<repo>/.agents/.backups/<YYYYMMDD-HHMMSS>/`

Copy the original file back from the latest timestamped folder if you ever want to revert.

## Enforcing Zero Drift in CI
Add a check step to `package.json` and your CI workflow:
```json
{
  "scripts": {
    "agent:sync": "npx agent-braid sync --scope workspace",
    "agent:check": "npx agent-braid check --scope workspace"
  }
}
```
`braid check` exits with code `1` whenever any generated client file drifts from `AGENTS.md` or `.agents/`.
