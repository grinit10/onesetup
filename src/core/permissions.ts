/**
 * @module core/permissions
 *
 * Turns the shared permission rules in `permissions.json` (written in Claude Code's syntax) into the
 * syntax each client understands.
 *
 * Claude Code uses the rules as they are. Cursor's CLI has no "ask" list and a different syntax:
 * `Bash(npm test:*)` becomes `Shell(npm)`, `Edit(src/**)` becomes `Write(src/**)`, and
 * `WebFetch(domain:example.com)` becomes `WebFetch(example.com)`. A rule that cannot be carried over
 * exactly is never loosened: an "allow" that is too narrow to express is dropped (the agent asks instead),
 * and a "deny" is widened to the whole command (the agent is stopped more often, never less).
 */
import type { PermissionsDef } from '../types.js';

/** The rules for one client plus anything the user should know about how they were translated. */
export interface TranslatedPermissions {
  /** Rules that run without asking. */
  allow: string[];
  /** Rules that always ask. Empty for clients with no such list. */
  ask: string[];
  /** Rules that are always refused. */
  deny: string[];
  /** Plain-language notes about rules that were dropped or widened. */
  warnings: string[];
}

/** Splits `Tool(specifier)` into its parts. A bare `Tool` has no specifier. */
function parseRule(rule: string): { tool: string; spec: string | null } {
  const match = /^([A-Za-z]+)(?:\((.*)\))?$/s.exec(rule);
  return { tool: match?.[1] ?? rule, spec: match?.[2] ?? null };
}

/** Removes a leading `./` so a path means the same thing in Cursor's globs. */
function cleanPath(spec: string): string {
  return spec.replace(/^\.\//, '');
}

/**
 * Translates one rule for Cursor's CLI.
 *
 * @param rule - Rule in Claude Code syntax.
 * @param decision - Which list the rule is in.
 * @returns The Cursor rule (or `null` if it is dropped) and a note when the meaning changed.
 */
function toCursorRule(rule: string, decision: 'allow' | 'deny'): { rule: string | null; note?: string } {
  const { tool, spec } = parseRule(rule);
  switch (tool) {
    case 'Read':
      return { rule: `Read(${spec === null ? '**' : cleanPath(spec)})` };
    case 'Edit':
      return { rule: `Write(${spec === null ? '**' : cleanPath(spec)})` };
    case 'WebFetch':
      return { rule: `WebFetch(${spec === null ? '*' : spec.replace(/^domain:/, '')})` };
    case 'Bash': {
      if (spec === null || spec === '*' || spec === ':*') return { rule: 'Shell(*)' };
      const words = spec.replace(/:\*$/, '').trim().split(/\s+/);
      if (words.length === 1) return { rule: `Shell(${words[0]})` };
      // Cursor can only name the first word of a command, so "git push" cannot be told apart from "git".
      if (decision === 'deny') return { rule: `Shell(${words[0]})`, note: `${rule} was widened to every ${words[0]} command, because Cursor can only match the first word` };
      return { rule: null, note: `${rule} was not written, because Cursor can only allow a whole command such as ${words[0]}` };
    }
    default:
      return { rule: null, note: `${rule} has no Cursor equivalent` };
  }
}

/**
 * Translates the shared rules for Cursor's CLI configuration.
 *
 * @param def - Shared rules from `permissions.json`.
 * @returns Cursor `allow` and `deny` lists, an empty `ask`, and notes about changed rules.
 */
export function toCursorPermissions(def: PermissionsDef): TranslatedPermissions {
  const out: TranslatedPermissions = { allow: [], ask: [], deny: [], warnings: [] };
  for (const decision of ['allow', 'deny'] as const) {
    for (const rule of def[decision]) {
      const result = toCursorRule(rule, decision);
      if (result.rule && !out[decision].includes(result.rule)) out[decision].push(result.rule);
      if (result.note) out.warnings.push(`cursor: ${result.note}.`);
    }
  }
  if (def.ask.length > 0) out.warnings.push('cursor: "ask" rules are not written, because Cursor already asks about anything that is not allowed.');
  return out;
}
