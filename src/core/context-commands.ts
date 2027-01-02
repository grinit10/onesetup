/** The kinds of shell commands that RTK OSS can shorten, so each kind can be switched on or off. */

export interface ContextCommandCategory {
  /** The name used in `context.json` and on the command line, such as `tests`. */
  id: 'git' | 'github' | 'files' | 'tests' | 'build' | 'lint' | 'infra';
  /** Short name shown in the desktop app. */
  label: string;
  /** What the group covers, in plain words. */
  description: string;
  /** Platforms where the group cannot work, with the name to show people. RTK runs the real Unix tools, which Windows does not have. */
  unavailableOn?: readonly { platform: NodeJS.Platform; name: string }[];
}

export const CONTEXT_COMMAND_CATEGORIES: readonly ContextCommandCategory[] = [
  { id: 'git', label: 'Git', description: 'git status, diff, log, show and branch' },
  { id: 'github', label: 'GitHub and GitLab', description: 'gh and glab commands such as pr list and issue view' },
  { id: 'files', label: 'Files and search', description: 'ls, tree, cat, head, find, grep, rg, wc and diff', unavailableOn: [{ platform: 'win32', name: 'Windows' }] },
  { id: 'tests', label: 'Test runners', description: 'jest, vitest, pytest, playwright, rspec, phpunit and ctest' },
  { id: 'build', label: 'Build and package tools', description: 'tsc, next, npm run, pnpm, cargo, go, dotnet, mvn, gradle, pip and uv' },
  { id: 'lint', label: 'Linters and formatters', description: 'eslint, prettier, ruff, mypy, golangci-lint, rubocop and phpstan' },
  { id: 'infra', label: 'Containers, cloud and network', description: 'docker, kubectl, aws, psql, curl and wget' },
];

export type ContextCommandCategoryId = ContextCommandCategory['id'];

/** The supported agents for user-level context optimization hooks. */
export const CONTEXT_CLIENTS = ['claude-code', 'codex', 'cursor', 'antigravity', 'copilot'] as const;
export type ContextClient = (typeof CONTEXT_CLIENTS)[number];

export function isContextClient(value: unknown): value is ContextClient {
  return (CONTEXT_CLIENTS as readonly string[]).includes(value as string);
}

/** The separate parts of context optimization that can each be turned off. */
export const CONTEXT_FEATURES = ['shell', 'native', 'metrics'] as const;
export type ContextFeature = (typeof CONTEXT_FEATURES)[number];

export function isContextCommandCategory(value: unknown): value is ContextCommandCategoryId {
  return CONTEXT_COMMAND_CATEGORIES.some((category) => category.id === value);
}

/** The name of the platform that stops this group from working, such as "Windows", or undefined when it can run here. */
export function unavailableOnName(id: ContextCommandCategoryId, platform: NodeJS.Platform): string | undefined {
  return CONTEXT_COMMAND_CATEGORIES.find((category) => category.id === id)?.unavailableOn?.find((entry) => entry.platform === platform)?.name;
}

/** True when the group can run on this platform. A group the user switched off is still "available". */
export function isCategoryAvailable(id: ContextCommandCategoryId, platform: NodeJS.Platform): boolean {
  return unavailableOnName(id, platform) === undefined;
}

/** Every name that `onesetup context enable|disable` accepts. */
export function contextSwitchNames(): string[] {
  return [
    ...CONTEXT_FEATURES,
    ...CONTEXT_COMMAND_CATEGORIES.map((category) => category.id),
    'auto-mode',
    ...CONTEXT_CLIENTS,
  ];
}
