import { createHash } from "node:crypto";
import { isScalar, parseDocument, visit } from "yaml";
import { type Mode, patternMatcher, Unreadable, WORKFLOW_LIMITS, Work } from "./ci-patterns";

/**
 * Which listed CI checks don't apply to a pull request because the workflow that would report
 * them is filtered by path or branch and this pull request doesn't match the filter
 * (`docs/codeharden-verification-mode.md`, "What one run does"; issue #227). Pure, and run only in
 * the reader's thread (`ci-reader.ts`): the app itself never calls this on its own thread.
 *
 * It only ever says "not applicable" when it can show that no workflow that could report the
 * name runs for this pull request: every workflow file read, every one that could produce the
 * name understood, and the changed files complete. Anything else (a file that doesn't parse or is
 * over `WORKFLOW_LIMITS`, a trigger or filter key it doesn't know, a pattern it can't translate, a
 * job name built from an expression, a name no workflow names) leaves the check required. The
 * filters are judged under the workflow files of every ref given (the head's and the base
 * branch's: GitHub takes them from the merge of the two), and each pattern under a narrow and a
 * broad reading of `**`/ (zero folders or not), so a reading GitHub might make differently never
 * makes a check not applicable.
 */

/** One workflow file as read from a ref. */
export interface WorkflowFile {
  path: string;
  /** Null: it is there and wasn't read (larger than `WORKFLOW_LIMITS.fileChars`). */
  text: string | null;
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

/** The change being judged, the reading of `**`/ and the work left for the answer. */
interface Judged extends Pick<FilterInput, "paths" | "complete" | "baseBranch" | "headBranch"> {
  mode: Mode;
  work: Work;
}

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

/** A filter's pattern list: a string or a non-empty list of strings. */
function patterns(value: unknown, negationAllowed: boolean): string[] {
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.length === 0) throw new Unreadable("filter list");
  if (list.length > WORKFLOW_LIMITS.patternsPerFilter) throw new Unreadable("filter list");
  for (const p of list) {
    if (typeof p !== "string") throw new Unreadable("filter list");
    if (p.startsWith("!") && !negationAllowed) throw new Unreadable("negation in an ignore list");
  }
  return list as string[];
}

/** Whether the list matches a value, later patterns overriding earlier ones (`!` negates). */
function matcherOf(list: readonly string[], on: Judged): (value: string) => boolean {
  const all = list.map((raw) => {
    const negated = raw.startsWith("!");
    return { negated, test: patternMatcher(negated ? raw.slice(1) : raw, on.mode, on.work) };
  });
  return (value) => {
    let matched = false;
    for (const p of all) if (p.test(value)) matched = !p.negated;
    return matched;
  };
}

function filtersOf(value: unknown, known: ReadonlySet<string>): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Unreadable("event filters");
  const f = value as Record<string, unknown>;
  for (const key of Object.keys(f)) if (!known.has(key)) throw new Unreadable("filter key");
  return f;
}

/** Whether a branch include/ignore pair lets this branch through. */
function branchPasses(f: Record<string, unknown>, branch: string, on: Judged): boolean {
  const include = f.branches;
  const ignore = f["branches-ignore"];
  if (include !== undefined && ignore !== undefined) throw new Unreadable("branches and ignore");
  if (include !== undefined) return matcherOf(patterns(include, true), on)(branch);
  if (ignore !== undefined) return !matcherOf(patterns(ignore, false), on)(branch);
  return true;
}

/** `pull_request`: runs unless its branch or path filters keep this pull request out. */
function pullRequestRuns(value: unknown, on: Judged): boolean {
  const f = filtersOf(value, PR_KEYS);
  if (!f) return true;
  if (!branchPasses(f, on.baseBranch, on)) return false;
  const include = f.paths;
  const ignore = f["paths-ignore"];
  if (include !== undefined && ignore !== undefined) throw new Unreadable("paths and ignore");
  if (include === undefined && ignore === undefined) return true;
  // A list that may be cut short can't show that no file matches.
  if (!on.complete) return true;
  if (include !== undefined) {
    const matches = matcherOf(patterns(include, true), on);
    return on.paths.some((p) => matches(p));
  }
  const ignored = matcherOf(patterns(ignore, false), on);
  return on.paths.some((p) => !ignored(p));
}

/**
 * `push` to the pull request's branch also reports on its head. Its path filters compare the push,
 * not the pull request, so only its branch and tag filters can keep it out.
 */
function pushRuns(value: unknown, on: Judged): boolean {
  const f = filtersOf(value, PUSH_KEYS);
  if (!f) return true;
  const branches = f.branches !== undefined || f["branches-ignore"] !== undefined;
  const tags = f.tags !== undefined || f["tags-ignore"] !== undefined;
  // Only tags: a branch push doesn't start it.
  if (!branches && tags) return false;
  return branchPasses(f, on.headBranch, on);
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
function mayRun(doc: Record<string, unknown>, on: Judged): boolean {
  return Object.entries(eventsOf(doc)).some(([event, value]) => {
    if (NEVER_ON_HEAD.has(event)) return false;
    if (event === "pull_request") return pullRequestRuns(value, on);
    if (event === "push") return pushRuns(value, on);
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

/** GitHub refuses a workflow that gives a key twice, so it can't be read here either. */
function distinctKeys(items: ReadonlyArray<{ key: unknown }>): void {
  const seen = new Set<string>();
  for (const { key } of items) {
    if (!isScalar(key)) throw new Unreadable("a key that isn't text");
    const name = String(key.value);
    if (seen.has(name)) throw new Unreadable("a key given twice");
    seen.add(name);
  }
}

/** What was read of each version of a file, by its text's hash; null: it can't be read. */
const versions = new Map<string, ParsedWorkflow | null>();
const VERSIONS_KEPT = 100;

/** The file as read, once per version: one commit's files differ from the next one's by few. */
function parseWorkflow(file: WorkflowFile): ParsedWorkflow {
  if (file.text === null || file.text.length > WORKFLOW_LIMITS.fileChars) {
    throw new Unreadable(file.path);
  }
  const version = createHash("sha256").update(file.text).digest("hex");
  let known = versions.get(version);
  if (known === undefined) {
    try {
      known = readWorkflow(file.path, file.text);
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      known = null;
    }
    versions.set(version, known);
    const [oldest] = versions.keys();
    if (versions.size > VERSIONS_KEPT && oldest !== undefined) versions.delete(oldest);
  }
  if (!known) throw new Unreadable(file.path);
  return known;
}

function readWorkflow(path: string, text: string): ParsedWorkflow {
  const unreadable = () => new Unreadable(path);
  let doc: unknown;
  try {
    // The library's own check for a key given twice compares each with every other one.
    const read = parseDocument(text, { uniqueKeys: false });
    if (read.errors.length > 0) throw unreadable();
    visit(read, { Map: (_, map) => distinctKeys(map.items) });
    doc = read.toJS({ maxAliasCount: 10 });
  } catch {
    throw unreadable();
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw unreadable();
  const jobs = (doc as Record<string, unknown>).jobs;
  if (!jobs || typeof jobs !== "object" || Array.isArray(jobs)) throw unreadable();
  const entries = Object.entries(jobs as Record<string, unknown>);
  if (entries.length > WORKFLOW_LIMITS.jobsPerFile) throw unreadable();
  const names = new Set<string>();
  const reported = new Set<string>();
  const templates = new Set<string>();
  let anyName = false;
  for (const [id, job] of entries) {
    if (!job || typeof job !== "object" || Array.isArray(job)) throw unreadable();
    const named = (job as Record<string, unknown>).name;
    if (named !== undefined && typeof named !== "string") throw unreadable();
    const name = named ?? id;
    if (name.length > WORKFLOW_LIMITS.nameChars) throw unreadable();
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

/** Whether one commit's files are together within what is read. */
const withinTotal = (files: readonly WorkflowFile[]) =>
  files.reduce((n, f) => n + (f.text?.length ?? 0), 0) <= WORKFLOW_LIMITS.totalChars;

/**
 * Whether a check of this name may be expected on the head under one ref's workflow files: true
 * unless the workflows that could report it are all known and none of them runs for this pull
 * request. Throws `Unreadable` when a file can't be read.
 */
function expectedIn(name: string, workflows: readonly ParsedWorkflow[], on: Judged): boolean {
  const producers = workflows.filter((w) => w.anyName || w.names.has(name));
  // Not a job name any workflow gives literally (a matrix job, a reusable workflow, another app).
  if (!producers.some((w) => w.names.has(name))) return true;
  return producers.some((w) => mayRun(w.doc, on));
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

export interface ExpectedJobs {
  jobs: ExpectedJob[];
  /** The files whose jobs aren't known, by path: they couldn't be read. */
  unreadable: string[];
}

/**
 * The jobs of every workflow that `pull_request` (or, for `event: "push"`, a push to
 * `headBranch`) starts, for the page's list of checks (`track/checks.ts`): a job whose workflow
 * runs reports on the head even when it is skipped, so one with no report is missing, and one
 * whose workflow is filtered out says so. A file that can't be read with certainty is named in
 * `unreadable`: never a check called missing on a guess, and never silently nothing.
 */
export function expectedJobs(
  files: readonly WorkflowFile[],
  event: "pull_request" | "push",
  change: Omit<FilterInput, "names" | "refs">,
): ExpectedJobs {
  if (!withinTotal(files)) return { jobs: [], unreadable: files.map((f) => f.path) };
  const work = new Work();
  const out: ExpectedJobs = { jobs: [], unreadable: [] };
  for (const file of files) {
    try {
      const jobs = jobsOf(file, event, change, work);
      if (out.jobs.length + jobs.length > WORKFLOW_LIMITS.jobs) throw new Unreadable(file.path);
      out.jobs.push(...jobs);
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      out.unreadable.push(file.path);
    }
  }
  return out;
}

function jobsOf(
  file: WorkflowFile,
  event: "pull_request" | "push",
  change: Omit<FilterInput, "names" | "refs">,
  work: Work,
): ExpectedJob[] {
  const { doc, reported, templates } = parseWorkflow(file);
  const events = eventsOf(doc);
  if (!Object.hasOwn(events, event)) return [];
  const value = events[event];
  const f = filtersOf(value, event === "push" ? PUSH_KEYS : PR_KEYS);
  const byPath = f !== null && (f.paths !== undefined || f["paths-ignore"] !== undefined);
  const answers = (["narrow", "broad"] as const).map((mode) => {
    const on: Judged = { ...change, mode, work };
    return event === "push" ? pushRuns(value, on) : pullRequestRuns(value, on);
  });
  // A push's path filters compare the push, and a list cut short can't be judged.
  const unjudged = byPath && (event === "push" || !change.complete);
  const runs = answers.every((a) => !a)
    ? "no"
    : unjudged || answers.some((a) => !a)
      ? "unknown"
      : "yes";
  const workflow =
    typeof doc.name === "string" ? doc.name.slice(0, 300) : (file.path.split("/").at(-1) as string);
  return [...reported, ...templates].map((name) => ({ name, workflow, path: file.path, runs }));
}

/** The names among `input.names` that no workflow would report for this pull request. */
export function notApplicableChecks(input: FilterInput): string[] {
  if (input.refs.length === 0 || !input.refs.every(withinTotal)) return [];
  let parsed: ParsedWorkflow[][];
  try {
    parsed = input.refs.map((files) => files.map(parseWorkflow));
  } catch {
    // One workflow file that can't be read might report any name.
    return [];
  }
  const work = new Work();
  return input.names.filter((name) =>
    parsed.every((workflows) =>
      (["narrow", "broad"] as const).every((mode) => {
        try {
          return !expectedIn(name, workflows, { ...input, mode, work });
        } catch (error) {
          if (error instanceof Unreadable) return false;
          throw error;
        }
      }),
    ),
  );
}
