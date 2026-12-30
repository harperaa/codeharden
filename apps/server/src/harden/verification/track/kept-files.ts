/**
 * What was fetched for a commit and doesn't change: its workflow files' texts, by blob (one
 * commit's differ from the next one's by a file or none), and the paths a pull request changes.
 * Kept while the commit is still followed (`keepOnly`).
 */

export interface PathList {
  paths: string[];
  complete: boolean;
}

/** A commit, or a branch, of a project. */
interface At {
  projectId: string;
  ref: string;
}

/** A pull request's head against its base branch: another base makes another list. */
interface Change extends At {
  number: number;
  base: string;
}

const refKey = (a: At) => JSON.stringify([a.projectId, a.ref]);
const changeKey = (c: Change) => JSON.stringify([c.projectId, c.number, c.ref, c.base]);

export class KeptFiles {
  private readonly texts = new Map<string, At & { blobs: ReadonlyMap<string, string> }>();
  private readonly lists = new Map<string, At & { list: PathList }>();

  text(blob: string): string | undefined {
    for (const { blobs } of this.texts.values()) {
      const text = blobs.get(blob);
      if (text !== undefined) return text;
    }
    return undefined;
  }

  setTexts(at: At, blobs: ReadonlyMap<string, string>): void {
    this.texts.set(refKey(at), { ...at, blobs });
  }

  paths(change: Change): PathList | undefined {
    return this.lists.get(changeKey(change))?.list;
  }

  setPaths(change: Change, list: PathList): void {
    this.lists.set(changeKey(change), { projectId: change.projectId, ref: change.ref, list });
  }

  /** Forget what the project's other commits and branches had. */
  keepOnly(projectId: string, refs: ReadonlySet<string>): void {
    for (const kept of [this.texts, this.lists]) {
      for (const [key, at] of kept) {
        if (at.projectId === projectId && !refs.has(at.ref)) kept.delete(key);
      }
    }
  }
}
