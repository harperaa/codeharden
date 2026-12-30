import { create } from "zustand";

/** Kept by this browser: a phone may show another project than the desk. */
const KEY = "codeden.den.project";
/** Kept for this tab, so a reload goes on with the project that is being named. */
const NEW_KEY = "codeden.den.new";

function read(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}
function write(storage: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, value);
  } catch {
    // It holds for as long as the page is open.
  }
}
const local = () => localStorage;
const session = () => sessionStorage;

interface Scope {
  /** The one project the Den shows; null: all of them. */
  projectId: string | null;
  /** Since when a new project is being named, in epoch milliseconds. Null: nobody starts one. */
  newSince: number | null;
  /** One that was made here a moment ago, which the server's lists may not have yet. */
  made: { id: string; name: string } | null;
}

export const useScope = create<Scope>()(() => ({
  projectId: read(local, KEY),
  newSince: Number(read(session, NEW_KEY)) || null,
  made: null,
}));

/** Shows one project, or all of them; whatever was being named is over with that. */
export function showProject(projectId: string | null): void {
  useScope.setState({ projectId, newSince: null });
  write(local, KEY, projectId);
  write(session, NEW_KEY, null);
}

/** Begins with a new project, in a room of its own. The one shown before is kept in mind. */
export function beginNewProject(): void {
  const newSince = Date.now();
  useScope.setState({ newSince });
  write(session, NEW_KEY, String(newSince));
}
