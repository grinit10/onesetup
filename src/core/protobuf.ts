/**
 * @module core/protobuf
 *
 * Minimal, read-only decoder for the protocol buffers wire format, without a schema.
 *
 * How it fits into Onesetup:
 * - Used by `core/sessions` to read Antigravity's conversation steps, which it stores as protobuf blobs
 *   in SQLite. Only a few known field numbers are read; everything else is skipped.
 *
 * Safety rules:
 * - Input comes from another program's files, so it is never trusted: a malformed or truncated buffer
 *   makes {@link fields} return `null` instead of throwing or reading out of bounds.
 * - Groups (wire types 3 and 4) are deprecated and not supported; a buffer that uses them is treated as malformed.
 */

/** A decoded field value: a number for varints, or the raw bytes of a length-delimited field. */
export type ProtoValue = number | Uint8Array;

/** Reads a varint at `at`. Returns `null` past the end or after more than 10 bytes. */
function varint(buf: Uint8Array, at: number): [value: number, next: number] | null {
  let value = 0;
  let scale = 1;
  for (let i = at; i < buf.length && i < at + 10; i += 1) {
    const byte = buf[i]!;
    value += (byte & 0x7f) * scale;
    scale *= 128;
    if ((byte & 0x80) === 0) return [value, i + 1];
  }
  return null;
}

/**
 * Splits one message into its top-level fields, in order, skipping fixed-width values.
 *
 * @param buf - Encoded message.
 * @returns `[fieldNumber, value]` pairs, or `null` if `buf` is not a well-formed message.
 */
export function fields(buf: Uint8Array): Array<[number, ProtoValue]> | null {
  const out: Array<[number, ProtoValue]> = [];
  let at = 0;
  while (at < buf.length) {
    const key = varint(buf, at);
    if (!key) return null;
    const field = Math.floor(key[0] / 8);
    const wire = key[0] % 8;
    at = key[1];
    if (field === 0) return null;
    if (wire === 0) {
      const v = varint(buf, at);
      if (!v) return null;
      out.push([field, v[0]]);
      at = v[1];
    } else if (wire === 2) {
      const len = varint(buf, at);
      if (!len || len[1] + len[0] > buf.length) return null;
      out.push([field, buf.subarray(len[1], len[1] + len[0])]);
      at = len[1] + len[0];
    } else if (wire === 1 || wire === 5) {
      at += wire === 1 ? 8 : 4;
      if (at > buf.length) return null;
    } else {
      return null;
    }
  }
  return out;
}

/**
 * Every value found by following field numbers down through nested messages.
 *
 * @example
 * // The text of field 2 inside field 19.
 * pick(payload, 19, 2)
 *
 * @param buf - Encoded message.
 * @param pathOfFields - Field numbers, outermost first. Repeated fields yield one value each.
 * @returns Matching values in order, or an empty array.
 */
export function pick(buf: Uint8Array, ...pathOfFields: number[]): ProtoValue[] {
  let current: ProtoValue[] = [buf];
  for (const field of pathOfFields) {
    current = current.flatMap((v) => (typeof v === 'number' ? [] : (fields(v) ?? []).filter(([n]) => n === field).map(([, value]) => value)));
  }
  return current;
}

/** The first value at `pathOfFields` as UTF-8 text, or `''` if there is none. */
export function pickText(buf: Uint8Array, ...pathOfFields: number[]): string {
  const value = pick(buf, ...pathOfFields)[0];
  return value === undefined || typeof value === 'number' ? '' : Buffer.from(value).toString('utf8');
}

/** The first value at `pathOfFields` as a number, or `null` if there is none. */
export function pickNumber(buf: Uint8Array, ...pathOfFields: number[]): number | null {
  const value = pick(buf, ...pathOfFields)[0];
  return typeof value === 'number' ? value : null;
}
