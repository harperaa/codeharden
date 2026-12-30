import type { DiffFileStat, Session } from "@codeden/contracts";
import type { FactoryPr } from "../../services/factory/github-port";

/** What a session would push now, as the pull request the factory's checks read. */
export function workingChange(
  session: Session,
  { title, body }: { title: string; body: string },
  files: readonly DiffFileStat[],
): FactoryPr {
  return {
    // No pull request yet: the checks read files, sizes, the title and the body, never the ref.
    ref: { number: 0, url: "", state: "open" },
    title,
    body,
    headSha: null,
    headBranch: session.branch ?? "",
    checks: "none",
    failedChecks: [],
    mergeable: "unknown",
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    files: files.map((f) => f.path),
    renamedFrom: files.flatMap((f) => (f.oldPath ? [f.oldPath] : [])),
    fileLines: files.map((f) => ({
      path: f.path,
      ...(f.oldPath ? { previousPath: f.oldPath } : {}),
      lines: f.additions + f.deletions,
    })),
  };
}
