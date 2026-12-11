# Security Policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

Please do not open a public issue. Use **Security → Report a vulnerability** on the GitHub repository to send a private report. Include the Onesetup version, your operating system, and the smallest set of files that shows the problem.

## What Onesetup protects against

Onesetup edits configuration files that contain credentials, and it can be run inside repositories written by other people. These are treated as vulnerabilities:

- **Escaping the repository.** With `--scope workspace`, nothing inside a repository (names, links, hook paths, state files, backup manifests) may cause a write, deletion, or restore outside that repository.
- **Command injection.** A hook path or name in `.agents/` may not add shell syntax to a generated hook command.
- **Losing user content.** Onesetup may not change or delete content it did not create without `--adopt`, and it may not change anything without saving a copy first.
- **Running a program from the repository.** `onesetup switch` and automatic capture start agents, git, and Onesetup by their full path, never from the repository's own folder, and no text from a session or repository is put on a command line.
- **Leaking credentials.** Known credential fields are redacted in `--diff` output and in notes written by `onesetup handoff capture`, and `onesetup init` does not copy files that git ignores into ones it commits. Backups are readable only by the current user where the operating system supports file modes, and are excluded from git.

## What Onesetup does not protect against

- **The git guardrail is a seatbelt, not a sandbox.** `guard-dangerous-git.mjs` recognizes common destructive commands. A command inside a script file, an alias, or a variable is not detected. Use your client's permission settings for enforcement.
- **Recognizing every secret.** Redaction knows common labels and token formats. A password in an ordinary sentence of a captured session stays in the note.
- **Running a repository's own hooks and MCP servers.** Syncing a repository writes its declared hooks and MCP servers into your clients' workspace configuration, and your client may then run them. Review `.agents/` in a repository you do not trust, just as you would review its build scripts, before running `onesetup sync` or `onesetup switch`, which syncs the client it opens unless you add `--no-sync`.
