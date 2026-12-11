# Troubleshooting

## Windows: NTFS Junctions vs Symlinks
- Onesetup uses NTFS directory junctions (`'junction'`) on `win32` so skill linking works without Administrator privileges or Windows Developer Mode.
- If a pre-existing directory in `~/.claude/skills/` or `~/.codex/skills/` fails to unlink because a running process has a file handle open inside it, close the IDE/CLI, re-run `onesetup sync`, and check `onesetup doctor`.

## Windows: Claude Desktop MSIX Config Location
- Microsoft Store / MSIX builds of Claude Desktop store their config in `%LOCALAPPDATA%\Claude-Data\claude_<package-id>\claude_desktop_config.json` rather than `%APPDATA%\Claude\claude_desktop_config.json`.
- Onesetup automatically checks `Claude-Data\claude_*` (picking the most recently modified config) before falling back to `%APPDATA%\Claude\`. Run `onesetup detect` to see the exact path resolved on your machine.

## Antigravity: `PreToolUse` Hook Denies Normal Commands
- Antigravity expects strict protojson containing `"decision": "allow"` for allowed `PreToolUse` calls. Returning `{}` causes Antigravity to treat the response as a denial.
- Ensure you are using the Onesetup `>=0.1.0` templates (`guard-dangerous-git.mjs`) which emit `{"decision":"allow"}`.

## Codex: Project Hooks Require Trust
- Codex ignores `.codex/hooks.json` inside untrusted repositories until the repo is marked trusted in `~/.codex/config.toml` or approved in the Codex UI.
- Run `codex doctor` to confirm Codex parses `~/.codex/config.toml`, `~/.codex/hooks.json`, and `~/.codex/agents/*.toml` with `0 fail`.

## `CONFLICTS (left untouched)`
- Something Onesetup did not create is where it wants to write. Nothing was lost. See [Conflicts](./how-it-works.md#conflicts) for your options.

## `Cannot use <file>` or a Parse Error
- The named file is not valid JSON or TOML. Onesetup stops before writing anything. Fix the reported line and sync again. Comments and trailing commas in JSON are accepted.

## Undoing a Sync
```bash
onesetup restore --scope global --list
onesetup restore --scope global
```
Use `--scope workspace` for a repository. See [Backups and restore](./how-it-works.md#backups-and-restore). Backups made by Onesetup 0.1.0 have no manifest, so copy those files back by hand.

## Checking for Drift in CI
Run `onesetup check --scope workspace`. It exits with 1 if a generated file differs from `AGENTS.md` or `.agents/`, or if there is a conflict. It passes on a fresh clone without running `onesetup sync` first.

If it fails only in CI, check that the generated files and `.agents/.state/` are committed. Onesetup 0.1.0 added `.agents/.state/` to `.gitignore`; remove that line.
