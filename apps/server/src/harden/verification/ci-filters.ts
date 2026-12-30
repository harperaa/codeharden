import { parse } from "yaml";

/**
 * Which listed CI checks don't apply to a pull request because the workflow that would report
 * them is filtered by path or branch and this pull request doesn't match the filter
 * (`docs/codeharden-verification-mode.md`, "What one run does"; issue #227). Pure.
 *
 * It only ever says "not applicable" when it can show that no workflow that could report the
 * name runs for this pull request: every workflow file read, every one that could produce the
 * name understood, and the changed files complete. Anything else (a file that doesn't parse, a
 * trigger or filter key it doesn't know, a pattern it can't translate, a job name built from an
 * expression, a name no workflow names) leaves the check required. The filters are judged under
 * the workflow files of every ref given (the head's and the base branch's: GitHub takes them from
 * the merge of the two), and each pattern under a narrow and a broad reading of `**`/ (zero
 * folders or not), so a reading GitHub might make differently never makes a check not applicable.
 */

/** One workflow file as read from a ref. */
export interface WorkflowFile {
  path: string;
  text: string;
}

export interface FilterInput {
  /** The listed check names to judge (those with no report on the head). */
  names: readonly string[];
  /** The workflow files at each ref GitHub may read them from; empty: nothing is judged. */
  refs: ReadonlyArray<readonly WorkflowFile[]>;
  /** Every path the pull request changes, renamed files' old paths included. */
  paths: readonly string[];
  /** False when GitHub's file list may be cut short: no path filter is judged then. */
  complete: boolean;
  /** The branch the pull request merges into (`pull_request`'s branch filters). */
  baseBranch: string;
  /** The pull request's own branch (`push`'s branch filters). */
  headBranch: string;
}

/** A workflow, or a part of it, this module can't read with certainty. */
class Unreadable extends Error {}

type Mode = "narrow" | "broad";

/** Triggers that never report on a pull request's head by themselves. */
const NEVER_ON_HEAD = new Set(["workflow_dispatch", "schedule", "merge_group"]);

const PR_KEYS = new Set(["types", "branches", "branches-ignore", "paths", "paths-ignore"]);
const PUSH_KEYS = new Set([
  "branches",
  "branches-ignore",
  "tags",
  "tags-ignore",
  "paths",
  "paths-ignore",
]);

const escapeRe = (c: string) => c.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/**
 * A GitHub filter pattern as a regular expression over a whole path or branch: `*` any run of
 * characters but `/`, `**` any run, `?` and `+` the preceding character zero-or-one and
 * one-or-more times, `[...]` one listed letter or digit (ranges of them), `\` an escape. `**`/
 * matches one folder or more (narrow) or none too (broad). Anything else is refused.
 */
export function patternRegExp(pattern: string, mode: Mode): RegExp {
  if (pattern === "" || pattern.endsWith("/")) throw new Unreadable(`pattern ${pattern}`);
  let out = "";
  let atom = false;
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i] as string;
    if (c === "\\") {
      const next = pattern[i + 1];
      if (next === undefined) throw new Unreadable(`pattern ${pattern}`);
      out += escapeRe(next);
      atom = true;
      i += 2;
    } else if (c === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += mode === "broad" ? "(?:.*/)?" : ".*/";
          i += 3;
        } else {
          out += ".*";
          i += 2;
        }
      } else {
        out += "[^/]*";
        i += 1;
      }
      atom = false;
    } else if (c === "?" || c === "+") {
      if (!atom) throw new Unreadable(`pattern ${pattern}`);
      out += c;
      atom = false;
      i += 1;
    } else if (c === "[") {
      const end = pattern.indexOf("]", i + 1);
      const body = end < 0 ? "" : pattern.slice(i + 1, end);
      if (!/^(?:[a-zA-Z0-9](?:-[a-zA-Z0-9])?)+$/.test(body)) {
        throw new Unreadable(`pattern ${pattern}`);
      }
      out += `[${body}]`;
      atom = true;
      i = end + 1;
    } else if (c === "]" || c === "!") {
      // `!` only negates at the start (taken off by the caller); elsewhere it is unclear.
      throw new Unreadable(`pattern ${pattern}`);
    } else {
      out += escapeRe(c);
      atom = true;
      i += 1;
    }
  }
  try {
    return new RegExp(`^${out}$`);
  } catch {
    throw new Unreadable(`pattern ${pattern}`);
  }
}

/** A filter's pattern list: a string or a non-empty list of strings. */
function patterns(value: unknown, negationAllowed: boolean): string[] {
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.length === 0) throw new Unreadable("filter list");
  for (const p of list) {
    if (typeof p !== "string") throw new Unreadable("filter list");
    if (p.startsWith("!") && !negationAllowed) throw new Unreadable("negation in an ignore list");
  }
  return list as string[];
}

/** Whether the list matches the value, later patterns overriding earlier ones (`!` negates). */
function matches(list: readonly string[], value: string, mode: Mode): boolean {
  let matched = false;
  for (const raw of list) {
    const negated = raw.startsWith("!");
    if (patternRegExp(negated ? raw.slice(1) : raw, mode).test(value)) matched = !negated;
  }
  return matched;
}

function filtersOf(value: unknown, known: ReadonlySet<string>): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Unreadable("event filters");
  const f = value as Record<string, unknown>;
  for (const key of Object.keys(f)) if (!known.has(key)) throw new Unreadable(`filter ${key}`);
  return f;
}

/** Whether a branch include/ignore pair lets this branch through. */
function branchPasses(f: Record<string, unknown>, branch: string, mode: Mode, key: string) {
  const include = f[key];
  const ignore = f[`${key}-ignore`];
  if (include !== undefined && ignore !== undefined) throw new Unreadable(`${key} and ignore`);
  if (include !== undefined) return matches(patterns(include, true), branch, mode);
  if (ignore !== undefined) return !matches(patterns(ignore, false), branch, mode);
  return true;
}

/** `pull_request`: runs unless its branch or path filters keep this pull request out. */
function pullRequestRuns(value: unknown, input: FilterInput, mode: Mode): boolean {
  const f = filtersOf(value, PR_KEYS);
  if (!f) return true;
  if (!branchPasses(f, input.baseBranch, mode, "branches")) return false;
  const include = f.paths;
  const ignore = f["paths-ignore"];
  if (include !== undefined && ignore !== undefined) throw new Unreadable("paths and ignore");
  if (include === undefined && ignore === undefined) return true;
  // A list that may be cut short can't show that no file matches.
  if (!input.complete) return true;
  if (include !== undefined) {
    const list = patterns(include, true);
    return input.paths.some((p) => matches(list, p, mode));
  }
  const list = patterns(ignore, false);
  return input.paths.some((p) => !matches(list, p, mode));
}

/**
 * `push` to the pull request's branch also reports on its head. Its path filters compare the push,
 * not the pull request, so only its branch and tag filters can keep it out.
 */
function pushRuns(value: unknown, input: FilterInput, mode: Mode): boolean {
  const f = filtersOf(value, PUSH_KEYS);
  if (!f) return true;
  const branches = f.branches !== undefined || f["branches-ignore"] !== undefined;
  const tags = f.tags !== undefined || f["tags-ignore"] !== undefined;
  // Only tags: a branch push doesn't start it.
  if (!branches && tags) return false;
  return branchPasses(f, input.headBranch, mode, "branches");
}

/** The workflow's triggers as a map of event to its filters. */
function eventsOf(doc: Record<string, unknown>): Record<string, unknown> {
  const on = doc.on;
  if (typeof on === "string") return { [on]: null };
  if (Array.isArray(on)) {
    if (!on.every((e) => typeof e === "string")) throw new Unreadable("on");
    return Object.fromEntries(on.map((e) => [e, null]));
  }
  if (on && typeof on === "object") return on as Record<string, unknown>;
  throw new Unreadable("on");
}

/** Whether the workflow may report on this pull request's head. */
function mayRun(doc: Record<string, unknown>, input: FilterInput, mode: Mode): boolean {
  return Object.entries(eventsOf(doc)).some(([event, value]) => {
    if (NEVER_ON_HEAD.has(event)) return false;
    if (event === "pull_request") return pullRequestRuns(value, input, mode);
    if (event === "push") return pushRuns(value, input, mode);
    // Any other trigger (`pull_request_target` included) isn't judged here.
    return true;
  });
}

interface ParsedWorkflow {
  doc: Record<string, unknown>;
  /** The job names it reports literally. */
  names: Set<string>;
  /** Those GitHub reports under exactly that name (no matrix, no called workflow). */
  reported: Set<string>;
  /** The other jobs' names, with a `${{ }}` part where GitHub puts a value. */
  templates: Set<string>;
  /** A job's name is built from an expression: it may report any name. */
  anyName: boolean;
}

function parseWorkflow(file: WorkflowFile): ParsedWorkflow {
  let doc: unknown;
  try {
    doc = parse(file.text, { maxAliasCount: 10 });
  } catch {
    throw new Unreadable(file.path);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Unreadable(file.path);
  const jobs = (doc as Record<string, unknown>).jobs;
  if (!jobs || typeof jobs !== "object" || Array.isArray(jobs)) throw new Unreadable(file.path);
  const names = new Set<string>();
  const reported = new Set<string>();
  const templates = new Set<string>();
  let anyName = false;
  for (const [id, job] of Object.entries(jobs as Record<string, unknown>)) {
    if (!job || typeof job !== "object" || Array.isArray(job)) throw new Unreadable(file.path);
    const named = (job as Record<string, unknown>).name;
    if (named !== undefined && typeof named !== "string") throw new Unreadable(file.path);
    const name = named ?? id;
    if (name.includes("${{")) {
      anyName = true;
      templates.add(name);
    } else {
      names.add(name);
      // GitHub reports a matrix job as "name (values)" and a called workflow's as "name / job".
      const j = job as { strategy?: { matrix?: unknown }; uses?: unknown };
      if (j.uses !== undefined) templates.add(`${name} / \${{ job }}`);
      else if (j.strategy?.matrix !== undefined) templates.add(`${name} (\${{ matrix }})`);
      else reported.add(name);
    }
  }
  return { doc: doc as Record<string, unknown>, names, reported, templates, anyName };
}

/**
 * Whether a check of this name may be expected on the head under one ref's workflow files: true
 * unless the workflows that could report it are all known and none of them runs for this pull
 * request. Throws `Unreadable` when a file can't be read.
 */
function expectedIn(
  name: string,
  workflows: readonly ParsedWorkflow[],
  input: FilterInput,
  mode: Mode,
): boolean {
  const producers = workflows.filter((w) => w.anyName || w.names.has(name));
  // Not a job name any workflow gives literally (a matrix job, a reusable workflow, another app).
  if (!producers.some((w) => w.names.has(name))) return true;
  return producers.some((w) => mayRun(w.doc, input, mode));
}

/** A job a head's workflows define, and whether GitHub runs its workflow there. */
export interface ExpectedJob {
  /** The job's name as the file gives it (a matrix job's still holds its `${{ }}` parts). */
  name: string;
  /** The workflow's name, or its file name without one. */
  workflow: string;
  path: string;
  runs: "yes" | "no" | "unknown";
}

/**
 * The jobs of every workflow that `pull_request` (or, for `event: "push"`, a push to
 * `headBranch`) starts, for the page's list of checks (`track/checks.ts`): a job whose workflow
 * runs reports on the head even when it is skipped, so one with no report is missing, and one
 * whose workflow is filtered out says so. A file or filter that can't be read with certainty
 * gives `unknown` or nothing: never a check called missing on a guess.
 */
export function expectedJobs(
  files: readonly WorkflowFile[],
  event: "pull_request" | "push",
  on: Omit<FilterInput, "names" | "refs">,
): ExpectedJob[] {
  const input: FilterInput = { ...on, names: [], refs: [] };
  return files.flatMap((file) => {
    try {
      const { doc, reported, templates } = parseWorkflow(file);
      const events = eventsOf(doc);
      if (!Object.hasOwn(events, event)) return [];
      const value = events[event];
      const f = filtersOf(value, event === "push" ? PUSH_KEYS : PR_KEYS);
      const byPath = f !== null && (f.paths !== undefined || f["paths-ignore"] !== undefined);
      const answers = (["narrow", "broad"] as const).map((mode) =>
        event === "push" ? pushRuns(value, input, mode) : pullRequestRuns(value, input, mode),
      );
      // A push's path filters compare the push, and a list cut short can't be judged.
      const unjudged = byPath && (event === "push" || !on.complete);
      const runs = answers.every((a) => !a)
        ? "no"
        : unjudged || answers.some((a) => !a)
          ? "unknown"
          : "yes";
      const workflow =
        typeof doc.name === "string" ? doc.name : (file.path.split("/").at(-1) ?? file.path);
      return [...reported, ...templates].map((name) => ({
        name,
        workflow,
        path: file.path,
        runs: runs as ExpectedJob["runs"],
      }));
    } catch (error) {
      if (error instanceof Unreadable) return [];
      throw error;
    }
  });
}

/** The names among `input.names` that no workflow would report for this pull request. */
export function notApplicableChecks(input: FilterInput): string[] {
  if (input.refs.length === 0) return [];
  let parsed: ParsedWorkflow[][];
  try {
    parsed = input.refs.map((files) => files.map(parseWorkflow));
  } catch {
    // One workflow file that can't be read might report any name.
    return [];
  }
  return input.names.filter((name) =>
    parsed.every((workflows) =>
      (["narrow", "broad"] as const).every((mode) => {
        try {
          return !expectedIn(name, workflows, input, mode);
        } catch (error) {
          if (error instanceof Unreadable) return false;
          throw error;
        }
      }),
    ),
  );
}
