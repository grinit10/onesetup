/**
 * @module core/sqlite
 *
 * Tiny read-only wrapper around Node's built-in `node:sqlite` (`DatabaseSync`) module.
 *
 * How it fits into Onesetup:
 * - Used by `core/sessions` to read Hermes Agent's `state.db` session and message history safely,
 *   even while Hermes is running.
 *
 * Safety rules:
 * - Loads `node:sqlite` lazily inside `try/catch` so Onesetup still runs cleanly on Node versions
 *   older than 22.5 (where `node:sqlite` does not exist) or when the database file is missing or locked.
 * - Always opens databases with `{ readOnly: true }` and closes the handle right after the query callback
 *   finishes so it never locks or modifies another agent's database.
 */

import { createRequire } from 'node:module';

/** Small subset of `node:sqlite`'s `DatabaseSync` methods that Onesetup uses. */
export interface ReadOnlyDb {
  /** Prepares a parameterized SQL query for reading rows. */
  prepare(sql: string): { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown };
  /** Closes the database connection right away. */
  close(): void;
}

/**
 * Opens a SQLite database in read-only mode, returning `null` if this Node version lacks `node:sqlite`
 * (pre-22.5) or if opening the file fails.
 *
 * @param file - Path to the SQLite database file (for example, Hermes's `state.db`).
 * @returns Open {@link ReadOnlyDb} handle, or `null` if unavailable or unreadable.
 */
export function openReadOnly(file: string): ReadOnlyDb | null {
  try {
    const sqlite = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (path: string, options: { readOnly: boolean }) => ReadOnlyDb };
    return new sqlite.DatabaseSync(file, { readOnly: true });
  } catch {
    return null;
  }
}

/**
 * Opens a SQLite database read-only, runs `read(db)`, and always closes the database right after.
 * If the database cannot be opened or the query fails, returns `fallback` instead of throwing.
 *
 * @example
 * const count = withDb('/home/alice/.hermes/state.db', 0, (db) => {
 *   const row = db.prepare('select count(*) as n from sessions').get() as { n: number };
 *   return row.n;
 * });
 *
 * @typeParam T - Type returned by `read` and `fallback`.
 * @param file - Path to the SQLite database file.
 * @param fallback - Value to return if opening or querying fails.
 * @param read - Callback that queries the open {@link ReadOnlyDb}.
 * @returns Result of `read(db)`, or `fallback` on any error.
 */
export function withDb<T>(file: string, fallback: T, read: (db: ReadOnlyDb) => T): T {
  const db = openReadOnly(file);
  if (!db) return fallback;
  let result = fallback;
  try {
    result = read(db);
  } catch {
    // Unreadable database or table: return fallback.
  }
  db.close();
  return result;
}
