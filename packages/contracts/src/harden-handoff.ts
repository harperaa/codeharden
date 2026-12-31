import { z } from "zod";
import { Id, Timestamp } from "./common";
import { ProjectExecutionBackend } from "./execution";

/**
 * "Continue on …" (CodeHarden, phase C10, `docs/codeharden-cloud-sandboxes.md` §8.3 option B, the
 * owner's decision of §14 question 5): a running agent session continues in a new session on
 * another place (this computer, Docker, a cloud backend). The work is committed (a `wip:` commit,
 * after asking, when there are uncommitted changes), the branch is pushed through the push rule,
 * a new session starts on the target from that branch with a brief written from the old one, and
 * the old one becomes read-only, its sandbox released by the archive rule. Not a true move: the
 * provider's own conversation doesn't follow; the brief says so to the new agent.
 *
 * Only a person starts one, from the picker (an HTTP route behind the sign-in): no agent tool,
 * MCP call or runner frame can. Every check the target's start makes runs before anything is
 * committed or pushed; a refusal changes nothing in the old session.
 */

/** One place the session could continue on, and why not when it can't. */
export const HardenHandoffTarget = z.object({
  backend: ProjectExecutionBackend,
  label: z.string().max(200),
  available: z.boolean(),
  reason: z.string().max(1000).nullable(),
});
export type HardenHandoffTarget = z.infer<typeof HardenHandoffTarget>;

/** Where a handed-over session continues, or where one came from. */
export const HardenHandoffLink = z.object({
  sessionId: Id,
  title: z.string().max(300).nullable(),
  /** The place it runs on (the new session) or ran on (the old one). */
  backend: ProjectExecutionBackend,
  label: z.string().max(200),
  at: Timestamp,
});
export type HardenHandoffLink = z.infer<typeof HardenHandoffLink>;

/** Where the session runs now, and whether its sandbox is stopped (reading its changes wakes it). */
export const HardenHandoffFrom = z.object({
  backend: ProjectExecutionBackend,
  label: z.string().max(200),
  /**
   * Its cloud sandbox was stopped to save cost: listing its uncommitted changes starts it for a
   * moment (a short paid run), which the dialog says before the person goes on.
   */
  stopped: z.boolean(),
});
export type HardenHandoffFrom = z.infer<typeof HardenHandoffFrom>;

/**
 * `GET /api/harden/sandboxes/sessions/:id/handoff`: where the session may continue, what stops it
 * now, and its handoff links. `blocked` is a reason that applies to every target (a PM chat, a
 * project not on GitHub, a handoff in flight or done); `turnRunning`: the dialog offers to wait.
 */
export const HardenHandoffOptions = z.object({
  sessionId: Id,
  blocked: z.string().max(1000).nullable(),
  turnRunning: z.boolean(),
  /** In flight now: the target's start hasn't finished. */
  inFlight: z.boolean(),
  branch: z.string().max(300).nullable(),
  /** Where it runs now (final review, minors 14 and 17); null for a session with no project. */
  from: HardenHandoffFrom.nullable().default(null),
  targets: z.array(HardenHandoffTarget).max(20),
  /** The session continues as this one: it is read-only. */
  continuedAs: HardenHandoffLink.nullable(),
  /** The session continues this one. */
  continuedFrom: HardenHandoffLink.nullable(),
});
export type HardenHandoffOptions = z.infer<typeof HardenHandoffOptions>;

/** The most uncommitted paths a handoff lists and commits; more is refused (commit them first). */
export const HARDEN_HANDOFF_CHANGES_MAX = 2000;

/** A path as git status reports it, relative to the repository's top folder. */
const ChangePath = z.string().min(1).max(4096);

/** A listing's fingerprint: SHA-256, hex. */
export const HardenHandoffFingerprint = z.string().regex(/^[0-9a-f]{64}$/);

/** How one uncommitted path differs from the last commit (the dialog groups by it). */
export const HardenHandoffChangeKind = z.enum([
  "modified",
  "added",
  "deleted",
  "renamed",
  "untracked",
  "conflicted",
]);
export type HardenHandoffChangeKind = z.infer<typeof HardenHandoffChangeKind>;

/**
 * What is at an uncommitted path (final review of the fixes, minor 9): a file; a symbolic link
 * (the commit takes the link, never what it points at); a submodule, or an untracked folder that
 * is a repository of its own (only its commit id, a gitlink, can be committed, never its files).
 */
export const HardenHandoffPathForm = z.enum(["file", "symlink", "submodule", "repository"]);
export type HardenHandoffPathForm = z.infer<typeof HardenHandoffPathForm>;

/** One uncommitted path as the session's runner lists it (`harden.git.changes`). */
export const HardenRunnerChange = z.object({
  path: ChangePath,
  /** A rename's old path: its removal goes into the same commit. */
  from: ChangePath.nullable(),
  kind: HardenHandoffChangeKind,
  /** What is there; a runner from before says nothing (a file). */
  form: HardenHandoffPathForm.default("file"),
});
export type HardenRunnerChange = z.infer<typeof HardenRunnerChange>;

/** One uncommitted path as the dialog shows it. */
export const HardenHandoffChange = HardenRunnerChange.extend({
  /**
   * Its name looks like a credential file's (`.env`, a private key, `*.pem`, `id_*`, a known
   * credentials file: the app's own secret-file list). Left out of the `wip:` commit unless the
   * person ticks it, and the server commits one only when it is named in `includeCredentials`.
   */
  credential: z.boolean(),
  /**
   * Its name (or a rename's old name) has a control, invisible or bidirectional-text character, a
   * space other than the plain one, or a combining mark, which could make it look like another
   * name: the dialog shows it escaped
   * (`hardenEscapePath`), and like a credential-looking file it is committed only when ticked on
   * its own (`includeCredentials`).
   */
  oddName: z.boolean().default(false),
});
export type HardenHandoffChange = z.infer<typeof HardenHandoffChange>;

/**
 * Characters that can make one name look like another (final review of the fixes, minor 9), by
 * code point: C0 and C1 controls and DEL, the soft hyphen, the Arabic letter mark, Hangul fillers,
 * the Mongolian vowel separator, zero-width characters and direction marks, the line and
 * paragraph separators and bidirectional embeddings and overrides, the word joiner and invisible
 * operators and isolates, the byte-order mark, the interlinear annotation characters, and the tag
 * characters (U+E0000-U+E007F, invisible).
 */
const ODD_NAME_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff9, 0xfffb],
  [0xe0000, 0xe007f],
];

/**
 * More look-alikes (final review, nit 10): every space other than the plain one (the no-break
 * spaces U+00A0, U+2007 and U+202F among them), and the combining and enclosing marks, which
 * include both blocks of variation selectors (U+FE00-U+FE0F, U+E0100-U+E01EF) and let a
 * decomposed name look exactly like a composed one.
 */
const ODD_NAME_CLASSES = /[\p{Zs}\p{Mn}\p{Me}]/u;

function oddChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  if (code !== 0x20 && ODD_NAME_CLASSES.test(ch)) return true;
  return ODD_NAME_RANGES.some(([low, high]) => code >= low && code <= high);
}

/** Whether a path has a character `hardenEscapePath` shows escaped. */
export function hardenOddPathName(path: string): boolean {
  return [...path].some(oddChar);
}

/** A path as the dialog shows it: every character `hardenOddPathName` finds, as `\u{…}`. */
export function hardenEscapePath(path: string): string {
  return [...path]
    .map((ch) =>
      oddChar(ch)
        ? `\\u{${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}}`
        : ch,
    )
    .join("");
}

/**
 * `POST …/handoff/changes { to }`: every path a `wip:` commit could take (untracked files
 * included, ignored ones never), listed after the same refusals a handoff's start makes, so a
 * refused target wakes nothing. `fingerprint` names the listing (the paths, their states and
 * their contents): the commit is made only while the working tree still matches it.
 */
export const HardenHandoffChanges = z.object({
  files: z.array(HardenHandoffChange).max(HARDEN_HANDOFF_CHANGES_MAX),
  /** More paths changed than the list holds: a handoff is refused until fewer are. */
  truncated: z.boolean(),
  fingerprint: HardenHandoffFingerprint,
  /** The session's stopped sandbox was started to read them (a short paid run). */
  woke: z.boolean(),
});
export type HardenHandoffChanges = z.infer<typeof HardenHandoffChanges>;

/** The body of `POST …/handoff/changes`. */
export const ListHardenHandoffChanges = z.object({ to: ProjectExecutionBackend });
export type ListHardenHandoffChanges = z.infer<typeof ListHardenHandoffChanges>;

/**
 * `POST …/handoff`. A session with uncommitted changes is refused (409 `uncommitted_changes`)
 * unless `uncommitted: "commit"`, and then only with the listing the person confirmed: its
 * `fingerprint` (409 `changes_changed` when the working tree no longer matches it, and the dialog
 * lists again) and `paths`, exactly the paths to commit, every one of them in the listing. A path
 * that looks like a credential file, or has an odd name, is committed only when it is also in
 * `includeCredentials` (ticked one by one). Listed paths that aren't committed stay uncommitted in
 * the old workspace, which the archive rule then keeps. `fingerprint` given with nothing to
 * commit still has to match, so a listing that changed under the dialog is shown again.
 */
export const StartHardenHandoff = z.object({
  to: ProjectExecutionBackend,
  uncommitted: z.enum(["commit", "refuse"]).default("refuse"),
  fingerprint: HardenHandoffFingerprint.optional(),
  paths: z.array(ChangePath).max(HARDEN_HANDOFF_CHANGES_MAX).default([]),
  includeCredentials: z.array(ChangePath).max(HARDEN_HANDOFF_CHANGES_MAX).default([]),
});
export type StartHardenHandoff = z.infer<typeof StartHardenHandoff>;
export type StartHardenHandoffInit = z.input<typeof StartHardenHandoff>;

/** What a handoff did. `started`: the new session runs; `starting`: its start is still going. */
export const HardenHandoffResult = z.object({
  status: z.enum(["started", "starting"]),
  from: Id,
  to: HardenHandoffLink,
  branch: z.string().max(300),
  /** The commit the branch was pushed at. */
  commit: z.string().max(64).nullable(),
  /** The confirmed paths went into a `wip:` commit first. */
  wipCommitted: z.boolean(),
  /** Listed paths left out of the commit: they stay uncommitted in the old workspace. */
  leftOut: z.int().nonnegative().default(0),
});
export type HardenHandoffResult = z.infer<typeof HardenHandoffResult>;

/**
 * The runner commands a handoff's `wip:` commit uses (spread into upstream's `RunnerCommand`
 * through `HardenRunnerCommands`): `harden.git.changes` lists every uncommitted path with a
 * fingerprint of the paths, their states and their contents; `harden.git.wip` lists again, refuses
 * with `changes_changed` unless the fingerprint still matches, and commits exactly `paths` (a
 * rename's old path with it), literal paths only, and checks the commit holds no other path and
 * that every ticked file's blob is its bytes as they are on disk (`wip_converted` otherwise, the
 * commit undone); a ticked file a git filter of the repository's applies to is refused before
 * anything is staged (`wip_filtered`). No filter driver of the repository's runs for any of the
 * three (each is set empty for that one git process).
 * `harden.git.handoffPush` is the handoff's push of a session on this computer (the home runner
 * only: the server refuses it for any other runner, whose pushes go through the push rule). Every
 * git process of these three runs with no hook of the repository's (an empty hooks path), so no
 * `pre-commit`, `post-commit`, `post-index-change` or `pre-push` hook can add files or act on the
 * app's behalf (final review of the fixes, minor 7).
 */
export const HardenHandoffRunnerCommands = [
  z.object({ name: z.literal("harden.git.changes"), cwd: z.string() }),
  z.object({
    name: z.literal("harden.git.wip"),
    cwd: z.string(),
    message: z.string().min(1).max(500),
    paths: z.array(ChangePath).min(1).max(HARDEN_HANDOFF_CHANGES_MAX),
    fingerprint: HardenHandoffFingerprint,
  }),
  z.object({
    name: z.literal("harden.git.handoffPush"),
    cwd: z.string(),
    /** The session's own branch, pushed to `origin` under the same name; never forced. */
    branch: z.string().min(1).max(255),
    setUpstream: z.boolean().optional(),
  }),
] as const;

/** Their results. */
export const HardenHandoffRunnerCommandResults = {
  "harden.git.changes": z.object({
    files: z.array(HardenRunnerChange).max(HARDEN_HANDOFF_CHANGES_MAX),
    truncated: z.boolean(),
    fingerprint: HardenHandoffFingerprint,
  }),
  "harden.git.wip": z.object({ commit: z.string().max(64).nullable() }),
  "harden.git.handoffPush": z.object({ remote: z.string(), branch: z.string() }),
} as const;

/** `<home>/harden-handoffs.json` (mode 0600): which session continues which. Ids and names only. */
export const HardenHandoffsFile = z.object({
  version: z.literal(1),
  handoffs: z
    .array(
      z.object({
        from: Id,
        to: Id,
        fromBackend: ProjectExecutionBackend,
        toBackend: ProjectExecutionBackend,
        at: Timestamp,
        /** The new session's start finished (the old one is read-only only then). */
        done: z.boolean(),
      }),
    )
    .max(10_000),
  /**
   * Handoffs whose new session was being started (final review, minor 16), written before the
   * start is asked: a server that stops in the middle knows after a restart which session the
   * start made, or that it made none. The start is correlated by `id` (final review of the
   * fixes, minor 11): the server's own start step writes `to` the moment the new session exists,
   * before it runs, so no guess by title or time is made. A file from before reads as none.
   */
  starting: z
    .array(
      z.object({
        from: Id,
        fromBackend: ProjectExecutionBackend,
        toBackend: ProjectExecutionBackend,
        /** The new session's title, as the start is asked for it. */
        title: z.string().max(300),
        at: Timestamp,
        /** This start's own random id. Absent in a file from before: then nothing is paired. */
        id: z.string().min(8).max(100).optional(),
        /** The session the start made, written as soon as it exists. */
        to: Id.optional(),
      }),
    )
    .max(100)
    .default([]),
});
export type HardenHandoffsFile = z.infer<typeof HardenHandoffsFile>;
export type HardenHandoffRecord = HardenHandoffsFile["handoffs"][number];
export type HardenHandoffStarting = HardenHandoffsFile["starting"][number];

/** The `wip:` commit's message for what wasn't committed. */
export function hardenWipMessage(label: string): string {
  return `wip: uncommitted work, handed over to ${label}`;
}

/** What the dialog and the brief say about a handoff, word for word on both sides. */
export const HARDEN_HANDOFF_TEXT = {
  notAMove:
    "This isn't a move: the agent's own conversation doesn't come along. The new session gets a brief of this one (what was asked, what is done, what is open) and the pushed branch.",
  lost: "Lost: this chat's live context, open terminals, the browser tab and the dev preview. Kept: every commit, the branch, this transcript (read-only).",
  fullAfter:
    "This session is Unrestricted; the new one starts at Full. On the computer running CodeHarden you can raise it again in its Permissions picker.",
  readOnly: "This session continues elsewhere and is read-only.",
  archivedKept:
    "This session is archived: its sandbox is kept, stopped, and takes no messages. Unarchive the session to continue it.",
  locked: "The orchestrator and PM chats can't be handed over.",
  notGithub:
    "Only a project on GitHub can continue elsewhere; this one can only stay on this computer.",
  running: "A turn is running: wait for it to finish or interrupt it first.",
  inFlight: "This session is already being handed over.",
  done: "This session was already handed over.",
  noBranch: "Only a session that works on its own git branch can continue elsewhere.",
  handingOver:
    "This session is being handed over: it takes no messages or answers until that is done, then continue in its new session.",
  sandboxStopped:
    "Its sandbox is stopped: going on starts it for a moment to read its uncommitted changes (a short paid run).",
  woke: "Its sandbox was started to read these (a short paid run); nothing has been committed or pushed yet.",
  listed: "Nothing has changed yet.",
  changesChanged: "The files changed since they were listed: check the list again.",
  credentialLeftOut: "Looks like a credential file: left out unless you tick it.",
  oddNameLeftOut:
    "Its name has invisible, control or look-alike characters (shown escaped): left out unless you tick it.",
  symlink: "A symbolic link: the commit takes the link, not the file it points at.",
  submodule: "A submodule: only the commit it points at is committed, not its files.",
  repository:
    "A folder that is a git repository of its own: only its commit id is committed, not its files.",
  leftOutStay:
    "Files you leave out stay uncommitted in this session's workspace, which is then kept rather than deleted. The commit holds the ticked paths and nothing else, each file with its bytes as they are on disk; no git hook or filter of the repository runs for it (commit or push), and a ticked file the repository's git filter or line-ending conversion would change is refused.",
  wipFiltered:
    "has a git filter of the repository's (a filter= attribute with a filter driver in the git config), which could put other content into the commit, so nothing was committed or pushed. Commit it in the session itself, or leave it out.",
  wipConverted:
    "would have been committed with other bytes than it has on disk (a line-ending, ident or encoding conversion of the repository's), so the wip: commit was undone and nothing was pushed. Commit it in the session itself, or leave it out.",
  bookUnreadable:
    "The handoffs file (harden-handoffs.json in the app's home) couldn't be read, so no handoff starts and every session it names is held read-only (every session in a sandbox and every archived one, when it can't be opened or names none) until it is fixed or removed on the computer running the app and the app is restarted.",
  abandoned:
    "The new session didn't start within 30 minutes, so it was stopped and this session stays usable.",
  fromSandbox:
    "This session ran in a sandbox: its branch's code and the brief were written by an agent there. They come to this computer as they are, so read them before running anything they add (scripts, setup commands, hooks).",
} as const;
