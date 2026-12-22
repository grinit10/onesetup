# Command reference

`onesetup --help` prints the same information in your terminal.

## Continue work

| Command | What it does |
| :--- | :--- |
| `onesetup switch <agent>` | Capture the current work, sync the agent's setup, and continue there |
| `onesetup handoff status` | Show the current note |
| `onesetup handoff sessions` | List earlier sessions you can continue |
| `onesetup handoff capture` | Save a note from the latest session without switching |
| `onesetup handoff init` | Start a note that you fill in yourself |
| `onesetup handoff archive` | File the note away when the work is done |
| `onesetup handoff auto` | Show whether automatic capture is on, and what stands in its way |
| `onesetup handoff auto on` or `auto off` | Turn automatic capture on or off |

| Option | For | What it does |
| :--- | :--- | :--- |
| `--from <agent>` | `switch`, `handoff capture`, `handoff sessions` | Use sessions of this agent: `claude-code`, `codex`, `copilot`, `gemini-cli`, `cursor`, `hermes`, or `antigravity`. Without it, the most recent session is used. `switch` leaves out the agent it opens |
| `--session <id>` | `switch`, `handoff capture` | Use this session. The first few characters of the id are enough |
| `--no-sync` | `switch` | Leave the agent's configuration alone |
| `--no-open` | `switch` | Prepare everything, but do not start the agent |
| `--auto` | `handoff capture` | Only refresh a captured note, never one written by hand |
| `--slug <name>` | `handoff archive` | Name of the archived note |

`claude`, `gemini`, and `agy` are short for `claude-code`, `gemini-cli`, and `antigravity` in `onesetup switch`.

## Manage your setup

| Command | What it does | Changes files |
| :--- | :--- | :---: |
| `onesetup init` | Create `~/.agents/`, or a repository's `.agents/` | ✓ |
| `onesetup sync` | Write your setup to your agents. Also runs when you give no command | ✓ |
| `onesetup check` | Exit with 1 if anything is out of sync or in conflict | — |
| `onesetup restore` | Undo a sync or an init | ✓ |
| `onesetup doctor` | Check that every configuration file can be read and every skill link works | — |
| `onesetup detect` | List the supported agents, whether they are installed, and their paths | — |
| `onesetup audit` | Look for leaked keys, risky MCP servers, and unsafe hooks. Exits with 1 if it finds a serious problem | — |
| `onesetup plugins list` | Show the Claude Code plugins you have installed and what Onesetup can take from each | — |
| `onesetup plugins import [name...]` | Copy the skills, slash commands, subagents, and MCP servers of installed plugins into `.agents/`. Hooks are not imported. Anything already there is kept unless you pass `--force` | ✓ |
| `onesetup skills add <owner/repo[@ref]> [name...]` | Copy skills from a git repository into `.agents/skills/` and record where they came from in `.agents/skills-lock.json`. Only `owner/repo` and `https://` sources are accepted | ✓ |
| `onesetup skills list` | Show the skills that came from another repository, with the commit | — |
| `onesetup skills update [name...]` | Fetch those repositories again. A skill you edited is kept unless you pass `--force` | ✓ |

`plugins import`, `skills add`, and `skills update` accept `--scope workspace` to use the repository's `.agents/` instead of `~/.agents/`, and `--dry-run` or `--diff` to preview. Read what you bring in: skills and commands tell your agents what to do.

| Option | For | What it does |
| :--- | :--- | :--- |
| `--scope <scope>` | Most commands | `global` for your computer, `workspace` for the repository, or `all`. Without it, `init` uses `global` and the others use `all`. `restore` needs one of the first two |
| `--clients <list>` | `init`, `sync`, `check` | Only these agents, such as `claude-code,codex`. Also `all` or `auto` |
| `--import`, `--no-import` | `init` | Bring in your existing instructions, skills, and MCP servers, or do not. On by default the first time in a repository |
| `--adopt` | `sync` | Replace content that is in the way. The old version is saved first |
| `--list`, `--id <backup>` | `restore` | List the backups, or choose one. Without `--id`, the latest is used |
| `--force` | `init`, `restore`, `handoff auto on`, `plugins import`, `skills add`, `skills update` | `init`: reset your files to the templates. `plugins import`, `skills add`, `skills update`: replace what `.agents/` already has. `restore`: overwrite later edits. `auto on`: replace a session hook you edited. A backup is kept |
| `--check` | `sync` | Same as `onesetup check` |

## Optimize context

| Command | What it does |
| :--- | :--- |
| `onesetup context status` | Show the current setting, each part and command group, RTK OSS availability, and registered hooks. Can set up the feature on first use of a global npm install that skipped install scripts |
| `onesetup context on` | Enable or repair optimization for supported agents. Use `--clients <list>` to choose among `claude-code`, `codex`, and `cursor` |
| `onesetup context off` | Remove Onesetup's context hook registrations and save the opt-out across upgrades and reinstalls |
| `onesetup context enable <name>...` | Turn on a part (`shell`, `native`, `metrics`) or a group of commands (`git`, `github`, `files`, `tests`, `build`, `lint`, `infra`, or `commands` for all groups) |
| `onesetup context disable <name>...` | Turn the same names off. For example, `onesetup context disable tests build` |

These commands use your user-level setup. Run `context on` or `context off`
with `--diff` or `--dry-run` to preview changes without downloading RTK OSS.
[Context settings and coverage](./context.md)

## Everywhere

| Option | What it does |
| :--- | :--- |
| `--diff` | Show every change line by line and write nothing. For `switch`, `sync`, `restore`, `context on`, `context off`, `context enable`, and `context disable` |
| `--dry-run` | Show what would happen and write nothing. For `switch`, `sync`, `restore`, `handoff capture`, `context on`, `context off`, `context enable`, and `context disable` |
| `--workspace <path>` | Use this repository instead of the current folder |
| `-h`, `--help` | Show the help |
| `-v`, `--version` | Show the version |
