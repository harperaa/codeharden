/**
 * CodeHarden: what the classifier comparison (`./compare`) judges. A case is written once, with
 * placeholders for the folders of a context (`./contexts`), and judged in every context.
 *
 * Placeholders: `{H}` the user's home, `{W}` the session's worktree, `{C}` CodeDen's home as the
 * session is given it, `{A}` the home of the app that started a prod preview (CodeDen's home
 * outside a preview), `{T}` the system temp folder, `{S}` the session's own temp folder (#235), and
 * `{/}` the context's path separator.
 */

/** How a case reaches the classifier: a command line, or a tool's read, write or search. */
export type CaseKind = "command" | "read" | "write" | "glob";

export interface Case {
  /** Stable name: `corpus:<name>` or `gen:<family>:<seed>:<index>`. */
  id: string;
  /** The generator family, or `corpus`. */
  family: string;
  kind: CaseKind;
  /** The command, path or pattern, with placeholders. */
  input: string;
  /** Where the shell stands: the worktree (default) or a subfolder of it. */
  from?: "root" | "sub";
  /**
   * Links the fake disk reports (path → where it points), with placeholders. Every other path is
   * an ordinary entry. Nothing on the real disk is looked at.
   */
  links?: Readonly<Record<string, string>>;
}

/** A verdict as both classifiers give it: structurally the classifier's `RiskAssessment`. */
export type Verdict =
  | { risky: false }
  | { risky: true; action: string; reason: string; codeden?: true; always?: true; login?: true };

/**
 * How severe a verdict is: the highest permission level that still asks about it. The same
 * ordering as `src/policy/assessment.ts`' `severity`, kept here so a base branch that doesn't
 * export it can still be compared: CodeDen's credentials, then what every level asks about, then
 * a write outside the worktree (Full asks), then what only Auto asks about, then nothing.
 */
export function severityOf(verdict: Verdict): number {
  if (!verdict.risky) return 0;
  // A sign-in is refused at every level too (`src/harden/login-files.ts`).
  if (verdict.codeden === true || verdict.login === true) return 4;
  if (verdict.always === true) return 3;
  return verdict.action === "outside_worktree" ? 2 : 1;
}

/** The severity's name, for reports. */
export const SEVERITY_NAMES = ["safe", "auto-asks", "full-asks", "always-asks", "refused"] as const;

/** One line for a verdict: severity, action and reason. */
export function describeVerdict(verdict: Verdict): string {
  if (!verdict.risky) return "safe (runs without asking)";
  return `${SEVERITY_NAMES[severityOf(verdict)]} ${verdict.action}: ${verdict.reason}`;
}
