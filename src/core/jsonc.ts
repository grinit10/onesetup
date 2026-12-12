/**
 * @module core/jsonc
 *
 * Reads and surgically edits JSON and JSONC files (JSON with `//` comments, trailing commas,
 * and optional UTF-8 BOM headers, which editors and AI tools commonly allow in config files).
 *
 * Why surgical editing matters:
 * - Users keep comments, custom key ordering, and unrelated settings in files like
 *   `~/.claude/settings.json` or `.vscode/mcp.json`.
 * - {@link editJsonSection} changes only the keys listed in `set` and `remove` inside a
 *   chosen `section`, keeping every comment, blank line, indentation style, and line ending intact.
 * - As a final safety check, {@link editJsonSection} re-parses the updated text and checks
 *   that every unrelated setting is untouched before returning it.
 */

import fs from 'node:fs';
import jsonc, { type ParseError } from 'jsonc-parser';
import { deepEqual } from './fs-utils.js';

/** A plain JSON object (`{ ... }`, never `null` and never an array). */
export type JsonObject = Record<string, unknown>;

/**
 * Checks whether `v` is a plain JSON object (and not `null` or an array).
 *
 * @param v - Value to check.
 * @returns `true` if `v` is a plain object.
 */
export function isObject(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Parses JSON or JSONC text (allowing comments, trailing commas, and a leading UTF-8 BOM).
 *
 * @example
 * parseJsonc('{\n  // user comment\n  "theme": "dark",\n}', 'settings.json');
 * // => { theme: 'dark' }
 *
 * @param text - Raw file text.
 * @param filePath - File path shown in the error message if parsing fails.
 * @returns Parsed value, or `undefined` if the file is empty or whitespace-only.
 * @throws {Error} If there is a syntax error, including the 1-based line number.
 */
export function parseJsonc(text: string, filePath: string): unknown {
  const body = text.replace(/^\uFEFF/, '');
  if (!body.trim()) return undefined;
  const errors: ParseError[] = [];
  const value: unknown = jsonc.parse(body, errors, { allowTrailingComma: true });
  const first = errors[0];
  if (first) {
    const line = body.slice(0, first.offset).split('\n').length;
    throw new Error(`Cannot parse ${filePath}: ${jsonc.printParseErrorCode(first.error)} at line ${line}.`);
  }
  return value;
}

/**
 * Parses JSON/JSONC text and checks that the top-level value is an object `{ ... }`.
 * Returns `{}` if `text` is `null` or empty.
 *
 * @param text - Raw file text, or `null` if the file does not exist yet.
 * @param filePath - File path shown in error messages.
 * @returns Parsed {@link JsonObject}, or `{}` when missing/empty.
 * @throws {Error} If the syntax is invalid or the top-level value is not an object (for example, an array).
 */
export function parseJsonObject(text: string | null, filePath: string): JsonObject {
  const value = text === null ? undefined : parseJsonc(text, filePath);
  if (value === undefined) return {};
  if (!isObject(value)) throw new Error(`Cannot use ${filePath}: expected a JSON object at the top level.`);
  return value;
}

/**
 * Reads a JSON/JSONC object file from disk, returning `fallback` if the file does not exist
 * or contains only whitespace/BOM.
 *
 * @example
 * const cfg = readJsonFile('/repo/.agents/onesetup.config.json', { clients: ['claude-code'] });
 *
 * @typeParam T - Expected object shape.
 * @param filePath - Path to the JSON/JSONC file.
 * @param fallback - Value returned when the file is missing or blank.
 * @returns Parsed object as `T`, or `fallback`.
 * @throws {Error} If the file has content that is invalid JSONC or not a JSON object.
 */
export function readJsonFile<T extends object>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  const text = fs.readFileSync(filePath, 'utf8');
  if (!text.replace(/^\uFEFF/, '').trim()) return fallback;
  return parseJsonObject(text, filePath) as T;
}

/**
 * Inserts or updates a single key inside JSONC text by splicing only the characters that need
 * to change, so surrounding comments and formatting stay untouched.
 *
 * Creates missing parent objects automatically when `parent` does not exist yet, and keeps
 * trailing inline comments and trailing commas on the previous property intact.
 *
 * @param text - Current JSONC text (without BOM).
 * @param keys - Property path from the root object to the key (for example, `['mcpServers', 'github']`).
 * @param value - Value to serialize at `keys`.
 * @param style - Indentation string and line ending (`\n` or `\r\n`) detected from the file.
 * @returns Updated JSONC text.
 */
function setValue(text: string, keys: string[], value: unknown, style: { indent: string; eol: string }): string {
  const { indent, eol } = style;
  const root = jsonc.parseTree(text, [], { allowTrailingComma: true })!;
  const key = keys.at(-1)!;

  const pad = indent.repeat(keys.length);
  const render = (v: unknown): string => JSON.stringify(v, null, indent).split('\n').join(`${eol}${pad}`);
  const splice = (offset: number, length: number, content: string): string =>
    text.slice(0, offset) + content + text.slice(offset + length);

  const existing = jsonc.findNodeAtLocation(root, keys);
  if (existing) return splice(existing.offset, existing.length, render(value));

  const parentKeys = keys.slice(0, -1);
  const parent = parentKeys.length > 0 ? jsonc.findNodeAtLocation(root, parentKeys) : root;
  // If an intermediate object (like `mcpServers`) is missing, create it holding `{ [key]: value }`.
  if (!parent) return setValue(text, parentKeys, { [key]: value }, style);

  const property = `${JSON.stringify(key)}: ${render(value)}`;
  const last = parent.children?.at(-1);
  if (!last) return splice(parent.offset + 1, 0, `${eol}${pad}${property}${text[parent.offset + 1] === '}' ? eol + indent.repeat(keys.length - 1) : ''}`);

  const afterLast = last.offset + last.length;
  const tail = text.slice(afterLast, parent.offset + parent.length - 1);
  const restOfLine = /^([ \t]*(,?)[ \t]*(?:\/\/[^\r\n]*)?)\r?\n/.exec(tail);
  if (!restOfLine) {
    // Handle one-line `{ "a": 1 }` objects or multiline objects whose closing `}` shares the last line.
    const sameLine = !/\n/.test(text.slice(parent.offset, afterLast));
    return splice(afterLast, 0, sameLine ? `, ${property}` : `,${eol}${pad}${property}`);
  }
  // Insert after any trailing `// comment` on the last property's line, preserving trailing-comma style.
  const line = restOfLine[1]!;
  const hasComma = restOfLine[2] === ',';
  return splice(afterLast, line.length, `${hasComma ? '' : ','}${line}${eol}${pad}${property}${hasComma ? ',' : ''}`);
}

/**
 * Describes which keys to add/update and which keys to delete inside one object path of a JSON file.
 */
export interface JsonSectionEdit {
  /** Path to the target object; use `[]` to edit top-level keys, or `['mcpServers']` for a nested block. */
  section: string[];
  /** Keys and values to insert or overwrite inside `section`. */
  set: JsonObject;
  /** Keys to remove from `section` if they exist. */
  remove: string[];
}

/**
 * Updates only the requested keys inside one object of a JSON/JSONC file, leaving comments,
 * indentation, line endings, key order, and all other settings exactly as they were.
 *
 * Before returning, re-parses the result and compares it against an in-memory expected copy so
 * Onesetup never accidentally alters settings it does not manage.
 *
 * @example
 * const before = '{\n  // keep me\n  "theme": "dark",\n  "mcpServers": { "old": {}, "custom": {} }\n}\n';
 * editJsonSection(before, 'settings.json', {
 *   section: ['mcpServers'],
 *   set: { docs: { url: 'https://example.com/mcp' } },
 *   remove: ['old'],
 * });
 * // Keeps `"// keep me"`, `"theme": "dark"`, and `"custom": {}`; removes `"old"` and adds `"docs"`.
 *
 * @param text - Existing file text, or `null` when creating a new file from scratch.
 * @param filePath - File path used in error messages.
 * @param edit - Which object path (`section`) to edit, keys to `set`, and keys to `remove`.
 * @returns Updated JSON/JSONC text with any original UTF-8 BOM preserved.
 * @throws {Error} If `section` exists as a non-object, JSONC is invalid, or an unrelated key changed.
 */
export function editJsonSection(text: string | null, filePath: string, edit: JsonSectionEdit): string {
  const bom = text?.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source = (text ?? '').slice(bom.length);
  let body = source.trim() ? source : '{}\n';

  // Build an independent expected copy in memory so we can verify afterwards that only `edit` keys changed.
  const expected = structuredClone(parseJsonObject(body, filePath));
  let target = expected;
  for (const key of edit.section) {
    const next = target[key];
    if (next !== undefined && !isObject(next)) {
      throw new Error(`Cannot edit ${filePath}: "${edit.section.join('.')}" is not an object.`);
    }
    const child: JsonObject = next ?? {};
    target[key] = child;
    target = child;
  }

  const indent = /\n([ \t]+)"/.exec(body)?.[1] ?? '  ';
  const eol = body.includes('\r\n') ? '\r\n' : '\n';

  for (const key of edit.remove) {
    if (!Object.hasOwn(target, key)) continue;
    delete target[key];
    body = jsonc.applyEdits(body, jsonc.modify(body, [...edit.section, key], undefined, {}));
  }
  for (const [key, value] of Object.entries(edit.set)) {
    target[key] = value;
    body = setValue(body, [...edit.section, key], value, { indent, eol });
  }

  if (!deepEqual(parseJsonObject(body, filePath), expected)) {
    throw new Error(`Refusing to write ${filePath}: the edit would have changed settings Onesetup does not manage.`);
  }
  return bom + body;
}
