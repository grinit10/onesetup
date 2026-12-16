# Using Onesetup from code

Onesetup exports typed functions for syncing, handoffs, and other operations. The package contains ES modules only.

```ts
import { runSync } from 'onesetup';

const result = runSync({ scope: 'workspace', workspace: '/path/to/repo', check: true, quiet: true });
if (!result.inSync) {
  console.error(result.changes, result.conflicts);
}
```

| Function | Same as |
| :--- | :--- |
| `runSwitch` | `onesetup switch` |
| `runHandoff`, `runSessions`, `runAutoCapture` | `onesetup handoff`, `handoff sessions`, `handoff auto` |
| `runInit` | `onesetup init` |
| `runSync` | `onesetup sync`, and `check` with `check: true` |
| `runRestore`, `listBackupSummaries` | `onesetup restore`, `restore --list` |
| `runDoctor` | `onesetup doctor` |
| `runDetect` | `onesetup detect` |
| `runAudit` | `onesetup audit` |

Pass `quiet: true` to stop them from printing. Most also take `home`, `env`, and `workspace`, so you can point them at another folder in a test.

`await getContextSavings()` reads the same seven-day report shown in the desktop
app. `await enableDefaultContext()` runs the setup used by CLI installers and
returns setup warnings. It respects `onesetup context off`. Both accept `home`,
`env`, and `platform` overrides. [Context settings and reporting](./context.md)

[`src/index.ts`](../src/index.ts) lists everything that is exported, and [`src/types.ts`](../src/types.ts) describes the options and results. Until version 1.0, they can change in any release.

Onesetup has two runtime dependencies, both parsers without dependencies of their own: [`smol-toml`](https://github.com/squirrelchat/smol-toml) and [`jsonc-parser`](https://github.com/microsoft/node-jsonc-parser).
