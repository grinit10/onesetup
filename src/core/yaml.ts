/**
 * @module core/yaml
 *
 * Reads and updates individual sections of a YAML file while keeping all surrounding comments,
 * indentation, and unrelated settings untouched.
 *
 * How it fits into Onesetup:
 * - Used by the Hermes adapter to update `mcp_servers` inside `~/.hermes/config.yaml`, and by
 *   `core/memory-sync` to read `memory.memory_char_limit` and `memory.user_char_limit`.
 * - {@link editYamlSection} only updates keys that actually changed and deletes keys in `remove`,
 *   returning the original text untouched when nothing changed so files are never reformatted needlessly.
 *   If removing keys leaves a section empty, the empty section key itself is removed instead of leaving `{}`.
 */

import { isMap, isScalar, parseDocument, type Document } from 'yaml';
import { deepEqual } from './fs-utils.js';
import { isObject, type JsonObject } from './jsonc.js';

/**
 * Parses a YAML string (treating `null` as an empty document) into an editable `yaml` `Document`.
 * Strips any leading UTF-8 BOM and ensures non-empty files start with a key-value mapping at the top level.
 *
 * @param text - Raw YAML text, or `null` when the file does not exist yet.
 * @param filePath - File path included in error messages if parsing fails.
 * @returns Parsed `yaml` `Document`.
 * @throws {Error} If the YAML has syntax errors or its root value is not a mapping (e.g., a list or scalar).
 */
function load(text: string | null, filePath: string): Document {
  const doc = parseDocument((text ?? '').replace(/^\uFEFF/, ''), { keepSourceTokens: false });
  const first = doc.errors[0];
  if (first) throw new Error(`Cannot parse ${filePath}: ${first.message.split('\n')[0]}`);
  if (doc.contents !== null && !isMap(doc.contents)) throw new Error(`Cannot use ${filePath}: expected a mapping at the top level.`);
  return doc;
}

/**
 * Parses YAML text and checks that the top-level value is a key-value mapping (`{ ... }`).
 * Returns `{}` if `text` is `null` or empty.
 *
 * @example
 * parseYamlObject('model: default\n', 'config.yaml');
 * // => { model: 'default' }
 *
 * @param text - Raw YAML text, or `null` when the file is missing.
 * @param filePath - File path shown in error messages if parsing fails.
 * @returns Plain {@link JsonObject}, or `{}` when empty.
 * @throws {Error} If the YAML has syntax errors or its top-level value is not a mapping.
 */
export function parseYamlObject(text: string | null, filePath: string): JsonObject {
  const value = load(text, filePath).toJSON() as unknown;
  return isObject(value) ? value : {};
}

/**
 * Reads one YAML key-value section as a plain JavaScript object, returning `{}` if the section is missing or null.
 *
 * @example
 * readYamlSection('mcp_servers:\n  github:\n    command: npx\n', 'config.yaml', ['mcp_servers']);
 * // Returns: { github: { command: 'npx' } }
 *
 * @param text - Raw YAML content, or `null`.
 * @param filePath - File path shown in error messages.
 * @param section - Key path to the section (for example, `['mcp_servers']`).
 * @returns Plain {@link JsonObject}, or `{}` when absent.
 * @throws {Error} If the YAML fails to parse or the value at `section` is not a key-value mapping.
 */
export function readYamlSection(text: string | null, filePath: string, section: string[]): JsonObject {
  const value: unknown = load(text, filePath).getIn(section)?.valueOf();
  const plain: unknown = value && typeof value === 'object' && 'toJSON' in value ? (value as { toJSON(): unknown }).toJSON() : value;
  if (plain === undefined || plain === null) return {};
  if (!isObject(plain)) throw new Error(`Cannot use ${filePath}: "${section.join('.')}" must be a mapping.`);
  return plain;
}

/**
 * Adds, updates, and removes keys inside one YAML section without touching comments or other sections.
 * Keys whose values are already equal are skipped, and if nothing changed the original `text` is returned as-is.
 *
 * @example
 * editYamlSection('# user comment\nmodel: gpt-5\n', 'config.yaml', {
 *   section: ['mcp_servers'],
 *   set: { github: { command: 'npx' } },
 *   remove: [],
 * });
 *
 * @param text - Existing YAML content, or `null` to start a new file.
 * @param filePath - File path shown in error messages.
 * @param edit - `section` key path, `set` entries to add/update, and `remove` keys to delete.
 * @returns Updated YAML text (with `lineWidth: 0` so long values do not wrap), or original `text` if unchanged.
 * @throws {Error} If `text` has invalid YAML or `edit.section` points to something that is not a mapping.
 */
export function editYamlSection(text: string | null, filePath: string, edit: { section: string[]; set: JsonObject; remove: string[] }): string {
  const doc = load(text, filePath);
  const current = readYamlSection(text, filePath, edit.section);
  let changed = false;
  for (const [key, value] of Object.entries(edit.set)) {
    if (deepEqual(current[key], value)) continue;
    doc.setIn([...edit.section, key], doc.createNode(value));
    changed = true;
  }
  for (const key of edit.remove) {
    if (!(key in current)) continue;
    doc.deleteIn([...edit.section, key]);
    changed = true;
  }
  if (!changed) return text ?? '';
  // An emptied section would otherwise be written as `section: {}`, which some tools read as a server list.
  const section = doc.getIn(edit.section);
  if (isMap(section) && section.items.length === 0) doc.deleteIn(edit.section);
  return doc.toString({ lineWidth: 0 });
}

/**
 * Safely reads a single scalar value (such as `memory.memory_char_limit`) from a YAML file,
 * returning `undefined` if the key is missing, not a scalar, or the YAML file cannot be parsed.
 *
 * @param text - Raw YAML content, or `null`.
 * @param filePath - File path passed to {@link load}.
 * @param keys - Key path to look up (for example, `['memory', 'memory_char_limit']`).
 * @returns Scalar value (number, string, boolean, etc.), or `undefined`.
 */
export function readYamlScalar(text: string | null, filePath: string, keys: string[]): unknown {
  try {
    const node = load(text, filePath).getIn(keys, true);
    return isScalar(node) ? node.value : undefined;
  } catch {
    return undefined;
  }
}
