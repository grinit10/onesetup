import assert from 'node:assert/strict';
import test from 'node:test';
import { fields, pick, pickNumber, pickText, type ProtoValue } from '../../src/core/protobuf.js';

/** Encodes a number as a protobuf varint, as a list of bytes. */
function varintBytes(n: number): number[] {
  const out: number[] = [];
  let v = n;
  do {
    let b = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return out;
}

/** One field: its key (number and wire type) followed by the payload bytes. */
function field(num: number, wire: number, payload: number[]): number[] {
  return [...varintBytes(num * 8 + wire), ...payload];
}

/** A varint field. */
function int(num: number, n: number): number[] {
  return field(num, 0, varintBytes(n));
}

/** A length-delimited field holding a nested message made of `parts`. */
function msg(num: number, ...parts: number[][]): number[] {
  const body = parts.flat();
  return field(num, 2, [...varintBytes(body.length), ...body]);
}

/** A length-delimited field holding UTF-8 text. */
function str(num: number, s: string): number[] {
  const bytes = [...new TextEncoder().encode(s)];
  return field(num, 2, [...varintBytes(bytes.length), ...bytes]);
}

function bytes(...values: number[]): Uint8Array {
  return Uint8Array.from(values);
}

/** Turns decoded values into plain arrays so they compare cleanly with deepEqual. */
function plain(values: Array<[number, ProtoValue]> | null): unknown {
  return values?.map(([n, v]) => [n, typeof v === 'number' ? v : [...v]]);
}

test('fields reads varints and length-delimited values in order', () => {
  const buf = Uint8Array.from([...int(1, 150), ...str(2, 'hi'), ...int(1, 5)]);
  assert.deepEqual(plain(fields(buf)), [
    [1, 150],
    [2, [104, 105]],
    [1, 5],
  ]);
});

test('fields decodes multi-byte field numbers and multi-byte varints', () => {
  // Field 16 needs a two-byte key, and 300 needs a two-byte varint.
  assert.deepEqual(plain(fields(bytes(...int(16, 300)))), [[16, 300]]);
});

test('fields decodes the largest varints a 10-byte encoding allows', () => {
  // Nine continuation bytes then 0x01 is 2^63: exactly ten bytes, the most a varint may use.
  const buf = bytes(0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01);
  assert.deepEqual(plain(fields(buf)), [[1, 2 ** 63]]);
});

test('fields rejects a varint that runs past 10 bytes', () => {
  const buf = bytes(0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01);
  assert.equal(fields(buf), null);
});

test('fields returns an empty list for an empty buffer', () => {
  assert.deepEqual(fields(new Uint8Array(0)), []);
});

test('fields rejects a key that is cut off before its last byte', () => {
  assert.equal(fields(bytes(0x80)), null);
});

test('fields rejects field number 0 in any wire type', () => {
  assert.equal(fields(bytes(0x00)), null);
  assert.equal(fields(bytes(0x02, 0x00)), null);
});

test('fields rejects a varint value that is cut off', () => {
  assert.equal(fields(bytes(0x08)), null);
  assert.equal(fields(bytes(0x08, 0x80)), null);
});

test('fields rejects a length that is cut off or points past the end', () => {
  assert.equal(fields(bytes(0x0a)), null);
  assert.equal(fields(bytes(0x0a, 0x05, 0x61)), null);
});

test('fields reads a zero-length value', () => {
  assert.deepEqual(plain(fields(bytes(0x0a, 0x00))), [[1, []]]);
});

test('fields skips 64-bit and 32-bit values but rejects them when cut off', () => {
  assert.deepEqual(fields(bytes(0x09, 1, 2, 3, 4, 5, 6, 7, 8)), []);
  assert.deepEqual(fields(bytes(0x0d, 1, 2, 3, 4)), []);
  assert.deepEqual(plain(fields(bytes(0x09, 1, 2, 3, 4, 5, 6, 7, 8, ...int(2, 7)))), [[2, 7]]);
  assert.equal(fields(bytes(0x09, 1, 2)), null);
  assert.equal(fields(bytes(0x0d, 1)), null);
});

test('fields rejects the deprecated group wire types and unknown wire types', () => {
  assert.equal(fields(bytes(0x0b)), null); // start group (3)
  assert.equal(fields(bytes(0x0c)), null); // end group (4)
  assert.equal(fields(bytes(0x0e)), null); // wire type 6
  assert.equal(fields(bytes(0x0f)), null); // wire type 7
});

test('pick with no path returns the message itself', () => {
  const buf = bytes(...int(1, 1));
  assert.deepEqual(pick(buf), [buf]);
});

test('pick follows nested fields and returns every repeated match', () => {
  const buf = bytes(...msg(19, str(2, 'hello'), str(2, 'again'), int(3, 9)));
  const values = pick(buf, 19, 2).map((v) => (typeof v === 'number' ? v : [...v]));
  assert.deepEqual(values, [[...new TextEncoder().encode('hello')], [...new TextEncoder().encode('again')]]);
  assert.deepEqual(pick(buf, 19, 3), [9]);
});

test('pick returns nothing when a path field is absent or stops at a number', () => {
  const buf = bytes(...int(1, 5));
  assert.deepEqual(pick(buf, 2), []);
  assert.deepEqual(pick(buf, 1, 2), []);
});

test('pick ignores nested bytes that are not a well-formed message', () => {
  const buf = bytes(...msg(1, [0x08]));
  assert.deepEqual(pick(buf, 1, 2), []);
});

test('pickText returns the first value as UTF-8 text', () => {
  const buf = bytes(...msg(19, str(2, 'héllo')));
  assert.equal(pickText(buf, 19, 2), 'héllo');
});

test('pickText returns an empty string when nothing matches or the match is a number', () => {
  const buf = bytes(...int(1, 5));
  assert.equal(pickText(buf, 2), '');
  assert.equal(pickText(buf, 1), '');
});

test('pickNumber returns the first varint at the path', () => {
  const buf = bytes(...msg(7, int(3, 42), int(3, 43)));
  assert.equal(pickNumber(buf, 7, 3), 42);
});

test('pickNumber returns null when nothing matches or the match is bytes', () => {
  const buf = bytes(...str(1, 'text'));
  assert.equal(pickNumber(buf, 2), null);
  assert.equal(pickNumber(buf, 1), null);
});
