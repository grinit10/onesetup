# Architectural Decisions

Durable engineering decisions for the Onesetup repository.

## 1. Transactional Filesystem Writes via `Plan`
- All adapters and sync commands plan mutations in memory through `Plan` (`src/core/plan.ts`) instead of writing directly with `fs`.
- `Plan.apply()` enforces `options.boundary` through symlinks, verifies files weren't edited mid-run, creates private (`0o700`/`0o600`) backups with `manifest.json`, and rolls back in reverse order on failure.

## 2. Surgical, Lossless Config Parsers
- Client config files retain user comments, trailing commas, indentation, BOM, and line endings by using dedicated editors (`jsonc-parser`, `json5`, `smol-toml`, `yaml`) rather than re-serializing whole files with `JSON.stringify`.

## 3. Committed Ownership State vs. Gitignored Local Data
- `.agents/.state/managed-workspace.json` is committed so collaborators syncing a repository prune the same Onesetup-managed entries when servers, hooks, or subagents are removed.
- `.agents/memory/local/` and `.agents/.backups/` remain gitignored because they contain machine-local session notes and potential credentials from backed-up configs.

## 4. Explicit `"types": ["node"]` in Node-Targeted `tsconfig` Files
- `tsconfig.json` (inherited by `tsconfig.test.json`), `desktop/tsconfig.electron.json`, and `desktop/tsconfig.test.json` explicitly set `"types": ["node"]` so TypeScript 6/7+ language servers and compilers resolve `node:*` built-in modules cleanly. `desktop/tsconfig.json` omits `"node"` because it targets the browser renderer.

## 5. Two-Stage PR Auto-Review for Public Fork Safety
- Pull requests from forks run deterministic checks (`scripts/pr-review.mjs`) under `pull_request` with `permissions: { contents: read }` and zero secrets, uploading a plain report artifact.
- Comment posting runs separately under `workflow_run` on trusted `main` without ever checking out PR head code. Because the report artifact is fork-controlled, the commenter only posts when the target PR's current head SHA equals `workflow_run.head_sha`. And optional LLM review (`ai-pr-review.yml`) is strictly maintainer-triggered and reads PR diffs only via GitHub API/CLI.
