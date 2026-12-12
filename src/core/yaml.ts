import { isMap, isScalar, parseDocument, type Document } from 'yaml';
import { deepEqual } from './fs-utils.js';
import { isObject, type JsonObject } from './jsonc.js';

function load(text: string | null, filePath: string): Document {
  const doc = parseDocument((text ?? '').replace(/^\uFEFF/, ''), { keepSourceTokens: false });
  const first = doc.errors[0];
  if (first) throw new Error(`Cannot parse ${filePath}: ${first.message.split('\n')[0]}`);
  if (doc.contents !== null && !isMap(doc.contents)) throw new Error(`Cannot use ${filePath}: expected a mapping at the top level.`);
  return doc;
}

/** The plain value of one mapping in a YAML file, or `{}` when it is not there. */
export function readYamlSection(text: string | null, filePath: string, section: string[]): JsonObject {
  const value: unknown = load(text, filePath).getIn(section)?.valueOf();
  const plain: unknown = value && typeof value === 'object' && 'toJSON' in value ? (value as { toJSON(): unknown }).toJSON() : value;
  if (plain === undefined || plain === null) return {};
  if (!isObject(plain)) throw new Error(`Cannot use ${filePath}: "${section.join('.')}" must be a mapping.`);
  return plain;
}

/**
 * Set and remove entries of one mapping in a YAML file. Everything else, comments included, is kept as it was, and
 * an entry whose value does not change is not rewritten.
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

/** A scalar setting such as `memory.memory_char_limit`, or undefined. */
export function readYamlScalar(text: string | null, filePath: string, keys: string[]): unknown {
  try {
    const node = load(text, filePath).getIn(keys, true);
    return isScalar(node) ? node.value : undefined;
  } catch {
    return undefined;
  }
}
