import { createRequire } from 'node:module';

/** The part of `node:sqlite` that Onesetup uses. */
export interface ReadOnlyDb {
  prepare(sql: string): { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown };
  close(): void;
}

/**
 * Open a database for reading, or return null when this Node.js has no SQLite (before 22.5) or the file cannot be
 * opened. Agents keep writing to their databases, so nothing is ever written or locked for longer than a query.
 */
export function openReadOnly(file: string): ReadOnlyDb | null {
  try {
    const sqlite = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (path: string, options: { readOnly: boolean }) => ReadOnlyDb };
    return new sqlite.DatabaseSync(file, { readOnly: true });
  } catch {
    return null;
  }
}

/** Run a read against a database and close it again, or return the fallback when it cannot be read. */
export function withDb<T>(file: string, fallback: T, read: (db: ReadOnlyDb) => T): T {
  const db = openReadOnly(file);
  if (!db) return fallback;
  try {
    return read(db);
  } catch {
    return fallback;
  } finally {
    db.close();
  }
}
