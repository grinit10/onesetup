# Contributing to `braid`

Thank you for helping weave AI coding tools together.

## Design Principles
1. **Zero runtime dependencies**: `braid` runs directly on Node.js `>=20` via `npx agent-braid` without needing an install or build step.
2. **Never clobber native client state**: Adapters must merge only managed keys/blocks, back up every mutated file first, and track managed IDs in `.agents/.state/`.
3. **Cross-platform by default**: Always support Windows (`win32`, including NTFS junctions and MSIX Claude Desktop paths), macOS (`darwin`), and Linux (`linux`).
4. **Pure path resolution**: Keep OS/path logic inside `src/core/paths.mjs` with injectable `{ home, platform, env, workspace }` so tests run deterministically on every OS.

## Local Development & Testing
```bash
git clone <repo-url>
cd braid
npm test
npm run pack:check
```

## Adding a New Client Adapter
1. Add global & workspace path resolution in `src/core/paths.mjs`.
2. Add installation markers in `src/core/detect.mjs`.
3. Create `src/adapters/<client>.mjs` implementing `{ id, label, capabilities, syncGlobal, syncWorkspace, importExisting }`.
4. Register the adapter in `src/adapters/index.mjs`.
5. Update `docs/clients.md`, `README.md`, and add unit + integration test coverage in `test/`.
