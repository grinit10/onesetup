import fs from 'node:fs';
import jsonc, { type ParseError } from 'jsonc-parser';
import { deepEqual } from './fs-utils.js';

export type JsonObject = Record<string, unknown>;

export function isObject(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Parse JSON, tolerating the comments, trailing commas, and BOM that editors allow in their config files. */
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

export function parseJsonObject(text: string | null, filePath: string): JsonObject {
  const value = text === null ? undefined : parseJsonc(text, filePath);
  if (value === undefined) return {};
  if (!isObject(value)) throw new Error(`Cannot use ${filePath}: expected a JSON object at the top level.`);
  return value;
}

export function readJsonFile<T extends object>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  const text = fs.readFileSync(filePath, 'utf8');
  if (!text.replace(/^\uFEFF/, '').trim()) return fallback;
  return parseJsonObject(text, filePath) as T;
}

/** Set one value, inserting text only where it is needed so neighbouring lines keep their exact layout. */
function setValue(text: string, keys: string[], value: unknown, style: { indent: string; eol: string }): string {
  const { indent, eol } = style;
  const root = jsonc.parseTree(text, [], { allowTrailingComma: true });
  const key = keys.at(-1);
  if (!root || key === undefined) throw new Error('Cannot edit an empty JSON document.');

  const pad = indent.repeat(keys.length);
  const render = (v: unknown): string => JSON.stringify(v, null, indent).split('\n').join(`${eol}${pad}`);
  const splice = (offset: number, length: number, content: string): string =>
    text.slice(0, offset) + content + text.slice(offset + length);

  const existing = jsonc.findNodeAtLocation(root, keys);
  if (existing) return splice(existing.offset, existing.length, render(value));

  const parentKeys = keys.slice(0, -1);
  const parent = parentKeys.length > 0 ? jsonc.findNodeAtLocation(root, parentKeys) : root;
  if (!parent) return setValue(text, parentKeys, { [key]: value }, style);

  const property = `${JSON.stringify(key)}: ${render(value)}`;
  const last = parent.children?.at(-1);
  if (!last) return splice(parent.offset + 1, 0, `${eol}${pad}${property}${text[parent.offset + 1] === '}' ? eol + indent.repeat(keys.length - 1) : ''}`);

  const afterLast = last.offset + last.length;
  const tail = text.slice(afterLast, parent.offset + parent.length - 1);
  const restOfLine = /^([ \t]*(,?)[ \t]*(?:\/\/[^\r\n]*)?)\r?\n/.exec(tail);
  if (!restOfLine) {
    const sameLine = !/\n/.test(text.slice(parent.offset, afterLast));
    return splice(afterLast, 0, sameLine ? `, ${property}` : `,${eol}${pad}${property}`);
  }
  // Add the new line after any comment that trails the last property, reusing an existing trailing comma.
  const line = restOfLine[1] ?? '';
  const hasComma = restOfLine[2] === ',';
  return splice(afterLast, line.length, `${hasComma ? '' : ','}${line}${eol}${pad}${property}${hasComma ? ',' : ''}`);
}

export interface JsonSectionEdit {
  /** Path to the object being edited; `[]` is the document root. */
  section: string[];
  set: JsonObject;
  remove: string[];
}

/**
 * Change only the named keys of one object, leaving comments, formatting, key order, and every other
 * value in the document alone. The result is re-parsed and compared before it is returned.
 */
export function editJsonSection(text: string | null, filePath: string, edit: JsonSectionEdit): string {
  const bom = text?.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source = (text ?? '').slice(bom.length);
  let body = source.trim() ? source : '{}\n';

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
