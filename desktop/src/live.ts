/**
 * Live updates for panels that load their own data.
 *
 * `App` bumps this number whenever files change on disk (or the window regains focus) while the
 * user has no unsaved edits. A panel that fetches its own data adds `useLiveRevision()` to its
 * effect's dependencies so it re-reads quietly, without a loading screen.
 *
 * @example
 * const revision = useLiveRevision();
 * useEffect(() => { void load(); }, [load, revision]);
 */
import { createContext, useContext } from 'react';

/** Increments on every external change the window should show. */
export const LiveRevision = createContext(0);

/** The current {@link LiveRevision}; changes when the files behind the window change. */
export function useLiveRevision(): number {
  return useContext(LiveRevision);
}
