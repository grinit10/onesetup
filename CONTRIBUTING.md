# Contributing to `braid`

Thank you for helping weave AI coding tools together.

## Design Principles
1. **Zero runtime dependencies**: `braid` compiles from strict TypeScript (`src/`) to `dist/` using only Node.js built-in modules (`node:fs`, `node:path`, `node:os`, `node:child_process`, `node:url`).
2. **Never clobber native client state**: Adapters must merge only managed keys/blocks, back up every mutated file first, and track managed IDs in `.agents/.state/`.
3. **Cross-platform by default**: Always support Windows (`win32`, including NTFS junctions and MSIX Claude Desktop paths), macOS (`darwin`), and Linux (`linux`).
4. **Pure path resolution**: Keep OS/path logic inside `src/core/paths.ts` with injectable `{ home, platform, env, workspace }` so tests run deterministically across OSes.

## Local Development & Testing
```bash
git clone <repo-url>
cd braid
npm install
npm run typecheck
npm test
npm run pack:check
```

## Adding a New Client Adapter
1. Add the client ID and typed paths to `src/types.ts` and `src/core/paths.ts`.
2. Add installation markers in `src/core/detect.ts`.
3. Create `src/adapters/<client>.ts` implementing `ClientAdapter` (`{ id, label, capabilities, syncGlobal, syncWorkspace, importExisting }`).
4. Register the adapter in `src/adapters/index.ts`.
5. Update `docs/clients.md`, `README.md`, and add unit + integration test coverage in `test/`.
