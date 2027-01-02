// Docs and comments must not describe behaviour that was removed ("When behaviour is removed" in
// AGENTS.md). REMOVED below lists what CodeHarden once did and no longer does, with the phrases
// that described it and what replaced it. The test reads the tracked docs and the fork's
// comments as text (no network, nothing run) and fails on a line that still describes one of
// them, outside ALLOWED.
//
// When a pull request removes behaviour, it adds an entry here in the same pull request. Keep a
// phrase to the wording that really described the removed behaviour: live features with similar
// words (the factory's auto-merge, "the Release workflow stays disabled") must not match.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Behaviour that was removed: the phrases that described it and what replaced it. */
const REMOVED = [
  {
    id: "managers-always-ask",
    what: "the orchestrator and the PMs ask the user for every merge, release and approval card, also when the user already asked for the work",
    replacedBy:
      "one yes from the user covers finishing the work (docs/codeharden-owner-grants.md, `apps/server/src/harden/owner-grants/`)",
    phrases: [
      /\bthe PM (?:can't|cannot|never) merges? (?:on its own|pull requests)\b/i,
      /\bIt never merges on its own\b/,
      /\bask you to act always wait for you\b/i,
      /\bmerges, releases, protected areas, untrusted authors and approvals follow the same rules as before\b/i,
    ],
  },
  {
    id: "verification-switch-person-only",
    what: "only a person switches verification mode, and no agent tool does",
    replacedBy:
      "a person, or the orchestrator or a PM on the owner's own words that name it (docs/codeharden-owner-grants.md)",
    phrases: [
      /\bno (?:agent|MCP) tool changes it, (?:and from another device|so no agent can switch)\b/i,
      /\bOnly a person changes it, on the computer running the app\b/i,
    ],
  },
  {
    id: "sync-auto-merge",
    what: 'the "Upstream sync merge" workflow merges an approved sync by itself',
    replacedBy:
      'the owner decides in CodeHarden, and a session merges on that yes with `scripts/harden/sync-merge.sh merge` (docs/codeharden-sync-cooldown.md, "The owner\'s decision")',
    phrases: [
      /(?<!\b(?:no|never) (?:sync |daily )?)\b(?:sync |daily )?workflow (?:may |will |then )?merges? (?:it|the sync|a sync|the pull request|approved|sync pull requests)\b/i,
      /\bmerged (?:at|on|in) the (?:sync workflow's |workflow's )?next (?:daily )?run\b/i,
      /\bmerges? it on (?:its|the) next (?:daily )?run\b/i,
      /\bmerged by the (?:sync )?workflow\b/i,
      /\bthe merge job\b/i,
      /\|\s*The automatic merge\s*\|/i,
      /\bonce approved, merged\b/i,
      /\bworkflow, after it merges a sync\b/i,
    ],
  },
  {
    id: "default-budget-refuses-starts",
    what: "workspaces at the default 20 GiB budget queue new starts, and sizes count every hard link in full",
    replacedBy:
      "only a budget a person set refuses starts (the default only warns), and a hard-linked file counts once (#224; docs/workspace-lifecycle.md, `apps/server/src/harden/storage-admission.ts`)",
    phrases: [/\bworkspaces at 20 GiB logical\b/i, /\blogical sizes include hard-linked files\b/i],
  },
  {
    id: "wait-after-approval",
    what: "a second 48-hour wait after `sync-approved` before the merge",
    replacedBy:
      "one 48-hour quarantine before a sync is made (`scripts/harden/upstream-eligible.sh`, `QUARANTINE_HOURS` in `scripts/harden/sync-cooldown.sh`); nothing waits after the approval",
    phrases: [
      /\b48 hours after (?:it is |it was |the |its )?approv/i,
      /\bapproved and then waited\b/i,
      /\bcooling down until\b/i,
      /\bstatus "Sync cooldown"/i,
      /\btwo waits\b/i,
    ],
  },
  {
    id: "workflow-release-after-sync",
    what: "a workflow cuts a release after it merges a sync",
    replacedBy:
      'a maintainer, or an agent the owner asked, runs `scripts/harden/release.sh` after the merge; no workflow releases (AGENTS.md "Releasing", docs/codeharden-npm-release.md)',
    phrases: [
      /\brelease job\b/i,
      /\bafter (?:the workflow|it) merges a sync,? it (?:makes|cuts|tags) a release\b/i,
      /\bright after the merge, in the same run\b/i,
      /\bsync workflow (?:releases|cuts a release|makes a release|tags a release)\b/i,
    ],
  },
  {
    id: "release-by-hand-and-approval",
    what: 'npm published only by hand, the installers by a separate "Desktop installers" workflow, and every release waiting for the owner\'s approval',
    replacedBy:
      '`scripts/harden/release.sh --publish` and the "Release CodeHarden" workflow (`harden-release.yml`), which publishes npm, the installers and the GitHub release on automatic checks; an approval is optional and a publish by hand is the fallback (docs/codeharden-release.md)',
    phrases: [
      /\bharden-desktop\.yml\b/,
      /"?\bDesktop installers\b"? workflow\b/i,
      /\bnothing (?:here )?(?:publishes|is published|runs)(?: to npm)? (?:from|in) CI\b/i,
      /\bno Trusted Publishing\b/i,
      /\bnpm\b[^.\n]{0,40}\bis (?:published|done) by hand\b/i,
      /\binstallers\b[^.\n]{0,60}\bwaits? for the owner's (?:own )?approval\b/i,
      /\bnpm is published by the owner's own approval\b/i,
      /\binstallers are built by a manual workflow\b/i,
      /\brelease workflow runs no unit tests\b/i,
    ],
  },
  {
    id: "release-yml-path",
    what: "upstream's Release workflow (`.github/workflows/release.yml`) as CodeHarden's release path",
    replacedBy:
      '`scripts/harden/release.sh --publish` for the release, which starts the "Release CodeHarden" workflow (`harden-release.yml`) for npm and the installers; release.yml stays disabled (AGENTS.md "Releasing")',
    phrases: [
      /\brelease\.yml\b[^.\n]{0,40}\b(?:publishes|releases|tags|cuts)\b/i,
      /\bRelease workflow (?:publishes|releases|cuts|makes|tags) (?:CodeHarden|the release|a release|this fork)/i,
      /\btag (?:triggers|starts|runs) (?:the |upstream's )?Release workflow\b/i,
      /\bto (?:release|publish)\b[^.\n]{0,30}\b(?:dispatch|run|enable) (?:the |upstream's )?Release workflow\b/i,
    ],
  },
  {
    id: "ci-single-job",
    what: 'CI as one job, "Build, test and install", and the sync reviews\' `tests: ran success`',
    replacedBy:
      'parallel jobs in `.github/workflows/ci.yml`: "Typecheck and lint", the test shards "Test (1/3)" to "Test (3/3)", "Build and install", then "CI result"; `sync-review.sh facts` says `tests: passed` when every shard ran its test step and passed',
    phrases: [
      /\bBuild, test and install\b/,
      /\bran success\b/,
      /\bone (?:build-and-test|Linux) job\b/i,
    ],
  },
  {
    id: "verification-ci-list-once",
    what: "verification's CI check list filled once, with every GitHub Actions check any recently merged pull request reported",
    replacedBy:
      "the default branch's required status checks, else the checks that reported on every recently merged pull request, filled again while code's (docs/codeharden-verification-design.md §3.2, \"How the list is filled\")",
    phrases: [
      /\bfilled once from (?:the GitHub Actions checks of )?(?:recently )?merged pull requests\b/i,
      /\bfills the list once\b/i,
      /\bfilled by code once from merged pull requests\b/i,
    ],
  },
  {
    id: "verification-review-not-reused",
    what: "verification's late-alert run reviewing the head again, and the reviewer's verdict kept only in memory until its run ends",
    replacedBy:
      'stored verdicts (`review.recorded`) reused when what they judged didn\'t change, delta reviews of new commits, and a stored verdict used after a restart (docs/codeharden-verification-mode.md, "Reruns: what a new run reuses")',
    phrases: [
      /\breusing results (?:comes|come) later\b/i,
      /\bverdict is held in memory\b/i,
      /\balert run (?:still )?runs the review\b/i,
      /\balert run runs every check again\b/i,
    ],
  },
  {
    id: "verification-one-reviewer-for-every-class",
    what: "verification giving every change class the factory's reviewer, with a per-class reviewer only planned",
    replacedBy:
      'the reviewer per change class, set by a person for docs-only, small and ordinary changes (`reviewByClass`; docs/codeharden-verification-mode.md, "The reviewer per change class")',
    phrases: [
      /\bevery change class gets today's reviewer\b/i,
      /\btoday's reviewer for every class\b/i,
      /\bchoosing a reviewer per class is a later phase\b/i,
    ],
  },
  {
    id: "verification-audit-never-reused",
    what: "verification never reusing an audit result, so the review was the only result kept between runs",
    replacedBy:
      'audit reuse: a stored audit failure with the same dependency files and command, under 24 hours old, fails `security` sooner while the head\'s own audit runs (`audit.recorded`; docs/codeharden-verification-mode.md, "Reruns: what a new run reuses")',
    phrases: [
      /\bonly the review is reused\b/i,
      /\bthe audit is never reused\b/i,
      /\bonly result that crosses heads is the review\b/i,
      /\baudit reuse (?:is|comes) (?:a )?later\b/i,
    ],
  },
  {
    id: "verification-mergeable-later",
    what: "keeping verified pull requests mergeable after other merges described as a later phase",
    replacedBy:
      'updates after a merge: a verified pull request that now conflicts is brought up to date with no fix round, two failed updates go to a person (docs/codeharden-verification-mode.md, "After a merge: keeping verified pull requests mergeable")',
    phrases: [
      /\bkeeping verified pull requests mergeable after other merges is a later phase\b/i,
      /\bnothing reads mergeability again after a merge\b/i,
    ],
  },
  {
    id: "verification-merge-order-later",
    what: "the merge order across verified pull requests and phase 4b described as not built yet",
    replacedBy:
      'the merge order on the Verification page: verified pull requests that share nothing first, linked ones older first with advice (docs/codeharden-verification-page.md, "Merge order (phase 4b)")',
    phrases: [
      /\bthe merge order across verified pull requests is a later part\b/i,
      /\bphase 4b is proposed\b/i,
      /\bthe first parts of phase 4b\b/i,
    ],
  },
  {
    id: "verification-path-filtered-always-required",
    what: "a listed CI check its workflow's path filter kept from starting always counting as not started",
    replacedBy:
      "a listed check whose workflow's path or branch filter doesn't match the pull request doesn't apply; one whose filter matches, or can't be read, still counts as not started (docs/codeharden-verification-mode.md, \"What one run does\"; issue #227)",
    phrases: [/\bnever as not required\b/i, /\bpath filter kept from starting\b/i],
  },
  {
    id: "home-asks-at-every-level",
    what: "an agent's access to CodeDen's own home outside its own folders asking for approval at every level",
    replacedBy:
      "refused at every level, Full included, with a message to stay in the worktree (#235; `packages/providers/src/harden/home-refusal.ts`, docs/harden/UPSTREAM-DEVIATIONS.md row 17)",
    phrases: [/\bCodeDen's (?:own )?home\b[^.\n]{0,80}\basks? at every level\b/i],
  },
  {
    id: "os-temp-writable-without-asking",
    what: "writes and deletes in the OS temp directory (`/tmp`, `$TMPDIR`, `%TEMP%`) counting as inside the worktree under Auto and Full",
    replacedBy:
      "each session's own temp folder, which `TMPDIR`, `TMP` and `TEMP` point at, counts as its own; an explicit write to the system temp folders asks at Auto and runs at Full (#235; `packages/providers/src/harden/session-temp.ts`, `system-temp.ts`, docs/harden/UPSTREAM-DEVIATIONS.md row 24)",
    phrases: [
      /\bOS temp directory\b[^\n]{0,160}?\bcounts as (?:inside the worktree|part of the workspace)\b/i,
    ],
  },
  {
    id: "vision-asks-for-every-change",
    what: "every change an agent makes to the project vision asking first",
    replacedBy:
      "a change that keeps every protected area is saved in the person's own turn without a question; one that drops or narrows an area asks, on a card with the changed lines (`apps/server/src/harden/vision-ask.ts`, docs/harden/UPSTREAM-DEVIATIONS.md row 34)",
    phrases: [
      /\bEvery change an agent makes (?:asks first|to the vision asks)\b/i,
      /\bEvery change an agent makes, the first vision included, needs\b/i,
      /\band every change to your vision also need your yes\b/i,
      /\bwants to save a vision for you, the first one included, CodeDen shows you a card\b/i,
      /\bget a card with the text, and it is saved\b/i,
    ],
  },
  {
    id: "temp-writes-ask-at-full",
    what: "an explicit write to the system temp folders asking at Full",
    replacedBy:
      "it asks at Auto and runs at Full (`packages/providers/src/harden/system-temp.ts`, docs/harden/UPSTREAM-DEVIATIONS.md row 24)",
    phrases: [/\bsystem temp folders?\b[^\n]{0,120}?\basks? (?:for approval )?at Auto and Full\b/i],
  },
  {
    id: "gh-deletes-ask-at-every-level",
    what: "deleting a release, or anything else inside a GitHub repository, asking at every level",
    replacedBy:
      "only what takes a whole repository away asks at every level; other deletes on GitHub ask at Auto (`packages/providers/src/harden/gh-destructive.ts`, docs/harden/UPSTREAM-DEVIATIONS.md row 21)",
    phrases: [
      /\bat every level\b[^.\n]{0,120}`gh release delete`/i,
      /`gh` commands that delete or archive on GitHub\b/i,
    ],
  },
  {
    id: "logins-ask-at-every-level",
    what: "an agent CLI's login file asking for approval at every level",
    replacedBy:
      "refused at every level, with a message to run the tool itself (`packages/providers/src/harden/home-refusal.ts`, `login-files.ts`, docs/harden/UPSTREAM-DEVIATIONS.md row 17)",
    phrases: [
      /\bThe agent CLIs' logins always ask\b/i,
      /\brequests to read these files require approval at every level\b/i,
      /\bWhat every level asks about still asks\b[^\n]{0,10}the agent CLIs' logins\b/i,
    ],
  },
  {
    id: "unwatched-approvals-denied-after-a-wait",
    what: "approvals of sessions nobody watches being denied after 30 minutes",
    replacedBy:
      "the card stays open as long as its session is alive, and a late answer reaches the agent as a message (`apps/server/src/harden/approval-wait.ts`, docs/harden/UPSTREAM-DEVIATIONS.md row 38)",
    phrases: [
      /\bwaits? 30 minutes for (?:you|the user), then (?:gets? a denial|(?:are|is) denied)\b/i,
    ],
  },
  {
    id: "verification-off-by-default",
    what: "verification mode being off in a factory project until a person switches it on",
    replacedBy:
      'on in the factory modes where nobody chose, a person\'s choice kept (`apps/server/src/harden/verification/mode-choice.ts`; docs/codeharden-verification-mode.md, "On by default")',
    phrases: [
      /\bVerification mode\b[^.\n]{0,80}\boff by default\b/i,
      /^- It is off by default\.$/,
      /\bVerificationProjectSettings\.mode`[^.\n]{0,20}\bdefault off\b/i,
      /\bSwitch on Verification mode in a factory project's PM strip\b/i,
    ],
  },
  {
    id: "verification-unavailable-asks-a-person",
    what: "a verification run without CI or without a reviewer going to a person",
    replacedBy:
      'the run ends `not_verified`, and the PM hears first where a person switched the mode on (`wasUnavailable` in `apps/server/src/harden/verification/outcome.ts`; docs/codeharden-verification-mode.md, "Not verified: nothing could judge it")',
    phrases: [
      /\bgoes to a person \(`ci_not_started`\)/i,
      /\bA person is also needed when no provider could take the review\b/i,
      /\bno test result at all and goes to a person\b/i,
    ],
  },
  {
    id: "verification-status-blocks-dashboard-merge",
    what: "verification's own commit status keeping the Dashboard from offering Merge",
    replacedBy:
      'the merge rule leaves that status out (`hardenWithoutVerification`) and asks whether CI passed (`apps/server/src/harden/ci-answers.ts`; docs/codeharden-dashboard.md, "Actions and their guards")',
    phrases: [/\bthe status adds a blocker there\b/i],
  },
  {
    id: "local-ci-from-the-folder",
    what: "the checks of a project without GitHub read from its folder",
    replacedBy:
      "the checks on the project's base branch, at the commit a change would merge into (`apps/server/src/harden/local-work.ts`, docs/harden/UPSTREAM-DEVIATIONS.md row 46)",
    phrases: [/`\.codeden\/project\.json`, read from the project's own folder\b/i],
  },
  {
    id: "rosetta-launch-switch",
    what: "the `ROSETTA_LAUNCH` switch of the Mac installer check, which started the Intel app on Apple silicon",
    replacedBy:
      "the check starts only the app built for the machine's own processor, with no switch (`apps/desktop/scripts/check-mac-signature.sh`, docs/harden/UPSTREAM-DEVIATIONS.md row 41)",
    phrases: [/\bROSETTA_LAUNCH\b/],
  },
];

/**
 * Lines that match a phrase but don't describe the removed behaviour as current: history,
 * upstream's own docs about upstream. `file` is the exact path, `pattern` matches the line,
 * `reason` is what a reviewer judges. An entry that excuses nothing fails as stale.
 */
const ALLOWED = [
  {
    id: "wait-after-approval",
    file: "docs/codeharden-sync-cooldown.md",
    pattern: /\(There used to be a second 48 hours after the approval, called the cooldown/,
    reason: "history: says the second wait (and the automatic merge after it) existed and is gone",
  },
  {
    id: "ci-single-job",
    file: "docs/DESIGN.md",
    pattern: /"CI on main is red \(Build, test and install on abc1234\)/,
    reason:
      "upstream's design doc: an example of the factory's status text naming a check, about any project's CI, not a description of CodeHarden's ci.yml",
  },
  {
    id: "home-asks-at-every-level",
    file: "docs/DESIGN.md",
    pattern:
      /In CodeDen's home, outside the session's own folders, anything but moving through it asks at every level/,
    reason:
      "upstream's design doc (§11.2, where a command runs) describes upstream's ask; CodeHarden refuses instead, listed in docs/harden/UPSTREAM-DEVIATIONS.md row 17",
  },
  {
    id: "home-asks-at-every-level",
    file: "docs/DESIGN.md",
    pattern: /A folder in CodeDen's own home outside the session's own folders asks at every level/,
    reason:
      "upstream's design doc (§11.2, the folder a provider names) describes upstream's ask; CodeHarden refuses instead, listed in docs/harden/UPSTREAM-DEVIATIONS.md row 17",
  },
  {
    id: "home-asks-at-every-level",
    file: "docs/security.md",
    pattern: /in CodeDen's own home it asks at every level/,
    reason:
      "upstream's security doc describes upstream's ask; CodeHarden refuses instead, listed in docs/harden/UPSTREAM-DEVIATIONS.md row 17",
  },
  {
    id: "release-yml-path",
    file: "docs/harden/UPSTREAM-DEVIATIONS.md",
    pattern:
      /^\| 44 \| Releasing \| A pushed version tag, or a person, starts the Release workflow/,
    reason: "the row's Upstream column describes upstream's release, which the fork doesn't use",
  },
  {
    id: "os-temp-writable-without-asking",
    file: "docs/DESIGN.md",
    pattern: /^- \*\*The OS temp directory\*\* \(`os\.tmpdir\(\)`/,
    reason:
      "upstream's design doc (§11.2) describes upstream's temp rule; CodeHarden gives each session its own temp folder instead, listed in docs/harden/UPSTREAM-DEVIATIONS.md row 24",
  },
  {
    id: "os-temp-writable-without-asking",
    file: "docs/security.md",
    pattern: /^\*\*The OS temp directory counts as part of the workspace\*\*/,
    reason:
      "upstream's security doc describes upstream's temp rule; CodeHarden gives each session its own temp folder instead, listed in docs/harden/UPSTREAM-DEVIATIONS.md row 24",
  },
];

/** Tracked files whose text, or whose comments, are scanned. */
const FULL_TEXT = [
  /^docs\/.+\.md$/,
  /^README\.md$/,
  /^AGENTS\.md$/,
  // The project's own principles, which the managers and the factory work by.
  /^\.codeden\/VISION\.md$/,
  /^apps\/server\/templates\/harden-sync\//,
];
/** The fork's scripts (shell, JS/TS, and extensionless ones such as the hook) and contracts. */
const COMMENTS_ONLY = [
  /^scripts\/harden\/(?:[^/]+\/)*(?:[^/]+\.(?:sh|[cm]?[jt]s)|[^/.]+)$/,
  /^packages\/contracts\/src\/harden-[^/]+\.ts$/,
];
/** Tests and their fixtures spell the phrases on purpose. */
const SKIPPED = [/\.test\.[cm]?[jt]s$/, /(?:^|\/)test-support\//, /\.(?:svg|png|ico|icns)$/];

function scanMode(file) {
  if (SKIPPED.some((p) => p.test(file))) return null;
  if (FULL_TEXT.some((p) => p.test(file))) return "text";
  if (COMMENTS_ONLY.some((p) => p.test(file))) return "comments";
  return null;
}

/** The comment part of one line ("" when it has none). Line-based, good enough for prose. */
function commentOf(file, line, text) {
  const shell = /\.(?:sh|ya?ml)$/.test(file) || text.startsWith("#!");
  const trimmed = line.trim();
  if (shell) {
    if (trimmed.startsWith("#!")) return "";
    if (trimmed.startsWith("#")) return trimmed;
    const at = line.indexOf(" # ");
    return at === -1 ? "" : line.slice(at + 3);
  }
  if (/^(?:\/\/|\/\*|\*)/.test(trimmed)) return trimmed;
  const at = line.indexOf(" // ");
  return at === -1 ? "" : line.slice(at + 4);
}

/** Every line of `text` that describes removed behaviour: `{ file, line, entry, text }`. */
function scan(file, text, mode = scanMode(file)) {
  if (!mode) return [];
  const hits = [];
  text.split("\n").forEach((raw, index) => {
    const line = mode === "text" ? raw : commentOf(file, raw, text);
    if (!line) return;
    for (const entry of REMOVED) {
      if (entry.phrases.some((p) => p.test(line))) {
        hits.push({ file, line: index + 1, entry, text: raw.trim() });
      }
    }
  });
  return hits;
}

/** Splits hits into those ALLOWED excuses and the rest; marks the entries used. */
function filterAllowed(hits, allowed = ALLOWED, used = new Set()) {
  return hits.filter((hit) => {
    const entry = allowed.find(
      (a) => a.id === hit.entry.id && a.file === hit.file && a.pattern.test(hit.text),
    );
    if (entry) used.add(entry);
    return !entry;
  });
}

function describeHit(hit) {
  return `${hit.file}:${hit.line}: describes removed behaviour "${hit.entry.what}" (${hit.entry.id}); now: ${hit.entry.replacedBy}`;
}

function trackedFiles() {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", env });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean);
}

describe("docs and comments don't describe removed behaviour", () => {
  it("no scanned line describes removed behaviour outside the allowed list", () => {
    const files = trackedFiles().filter((file) => scanMode(file));
    expect(files).toContain("AGENTS.md");
    expect(files).toContain(".codeden/VISION.md");
    expect(files).toContain("docs/codeharden-sync-cooldown.md");
    expect(files).toContain("scripts/harden/sync-merge.sh");
    const used = new Set();
    const hits = [];
    for (const file of files) {
      let text;
      try {
        text = readFileSync(`${ROOT}/${file}`, "utf8");
      } catch {
        continue; // deleted in the working tree but still in the index
      }
      hits.push(...filterAllowed(scan(file, text), ALLOWED, used));
    }
    const message = hits.map(describeHit).join("\n");
    expect(
      message,
      "Rewrite these lines to say what happens now, or, if a line is history, add an ALLOWED entry with its reason.",
    ).toBe("");
    const stale = ALLOWED.filter((entry) => !used.has(entry));
    expect(
      stale.map((e) => `${e.file}: ${e.pattern}`),
      "These ALLOWED entries excuse nothing any more: remove them.",
    ).toEqual([]);
  });

  it("every entry says what was removed and what replaced it; every allow has a reason", () => {
    const ids = REMOVED.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of REMOVED) {
      expect(entry.what.length, entry.id).toBeGreaterThan(10);
      expect(entry.replacedBy.length, entry.id).toBeGreaterThan(10);
      expect(entry.phrases.length, entry.id).toBeGreaterThan(0);
    }
    for (const allow of ALLOWED) {
      expect(ids, `${allow.file}: unknown id`).toContain(allow.id);
      expect(allow.reason.trim().length, allow.file).toBeGreaterThan(10);
    }
  });

  it("flags the wording that described the removed behaviour, with file, line and pointer", () => {
    const samples = {
      "sync-auto-merge": [
        "Review it, then label it: `sync-approved` (the workflow merges it on its next daily run, if its checks pass).",
        "then reviewed twice for security and function and, once approved, merged at the next daily run.",
        "| The automatic merge | The merge job asks the rule. |",
        'The "Upstream sync merge" workflow, after it merges a sync pull request, and a maintainer.',
        "a sync that changes one is not merged by the workflow.",
      ],
      "wait-after-approval": [
        "reviewed, and merged 48 hours after approval.",
        "Upstream changes reach users only after they were approved and then waited 48 hours.",
        'pending with the time it ends ("Cooling down until 2026-01-07 14:55 UTC")',
        "So there are two waits, 48 hours before a sync and 48 hours after.",
      ],
      "workflow-release-after-sync": [
        "After the workflow merges a sync it makes a release on `harden`.",
        "| It is released | right after the merge, in the same run |",
        "The sync workflow's release job runs the same script.",
      ],
      "release-by-hand-and-approval": [
        "A release is cut by script, npm is published by the owner's own approval for each release.",
        "So nothing publishes from CI, and no token is stored anywhere.",
        "Desktop installers are built by a manual workflow.",
        "- **Releases:** the release workflow runs no unit tests of its own.",
      ],
      "release-yml-path": [
        "Pushing the tag triggers the Release workflow, which publishes to npm.",
        "`.github/workflows/release.yml` publishes the package.",
        "To release, dispatch the Release workflow from the Actions tab.",
      ],
      "vision-asks-for-every-change": [
        "Every change an agent makes asks first, in every project and mode.",
        "Every change an agent makes, the first vision included, needs the person's own yes.",
        "raising the budget and every change to your vision also need your yes to a card.",
        "When the orchestrator wants to save a vision for you, the first one included, CodeDen shows you a card with the changed lines.",
        "Then you get a card with the text, and it is saved when you say yes to that.",
      ],
      "temp-writes-ask-at-full": [
        "An explicit write to the system temp folders (`> /tmp/x`) asks at Auto and Full.",
      ],
      "gh-deletes-ask-at-every-level": [
        "Asks at every level, Full included: `gh repo delete`, `gh repo archive`, `gh release delete`.",
        "and `gh` commands that delete or archive on GitHub still ask.",
      ],
      "logins-ask-at-every-level": [
        "**The agent CLIs' logins always ask.** The agent CLIs keep your logins as plain files.",
        "Agents' requests to read these files require approval at every level.",
        "What every level asks about still asks (the agent CLIs' logins, agents' own allow-lists).",
      ],
      "unwatched-approvals-denied-after-a-wait": [
        "A session that asks for an approval waits 30 minutes for you, then gets a denial telling it to find another way.",
        "Sessions started by an automation in other modes wait 30 minutes for the user, then are denied.",
      ],
    };
    for (const [id, lines] of Object.entries(samples)) {
      for (const line of lines) {
        const hits = scan("docs/example.md", `Intro.\n${line}\n`);
        expect(
          hits.map((h) => h.entry.id),
          line,
        ).toContain(id);
        const hit = hits.find((h) => h.entry.id === id);
        expect(hit.line).toBe(2);
        expect(describeHit(hit)).toMatch(/^docs\/example\.md:2: describes removed behaviour/);
        expect(describeHit(hit)).toContain(`"${hit.entry.what}"`);
        expect(describeHit(hit)).toContain(`now: ${hit.entry.replacedBy}`);
        expect(describeHit(hit)).not.toContain("\n");
      }
    }
  });

  it("leaves live features and today's wording alone", () => {
    const fine = [
      "With **auto-merge** on, trusted work joins the merge queue and CodeDen squash-merges it.",
      "After an automatic merge the factory watches CI on the default branch for up to 120 minutes.",
      "Upstream's Release workflow (`.github/workflows/release.yml`) is disabled here and stays disabled.",
      "The Release workflow stays disabled: it reacts to every `v*.*.*` tag and publishes to npm.",
      "`sync-approved` is the second review's verdict, and nothing merges it by itself.",
      "No sync is merged by itself. The second review approves.",
      "No workflow runs it, and no workflow merges a sync: a maintainer runs it.",
      'the "Upstream sync merge" workflow merges nothing and cuts no tag.',
      "There is one wait, the 48 hours before a sync.",
      "`gh repo delete` asks at every level. `gh release delete` asks at Auto alone.",
      "An explicit write in the system temp folders asks at Auto and runs at Full.",
    ];
    for (const line of fine) expect(scan("docs/example.md", line), line).toEqual([]);
  });

  it("scans the docs and the fork's comments, not code, tests or the changelog", () => {
    expect(scanMode("docs/codeharden-sync-cooldown.md")).toBe("text");
    expect(scanMode("README.md")).toBe("text");
    expect(scanMode("AGENTS.md")).toBe("text");
    expect(scanMode(".codeden/VISION.md")).toBe("text");
    expect(scanMode("apps/server/templates/harden-sync/upstream-sync-review.md")).toBe("text");
    expect(scanMode("scripts/harden/sync-merge.sh")).toBe("comments");
    expect(scanMode("scripts/harden/hooks/pre-push")).toBe("comments");
    expect(scanMode("packages/contracts/src/harden-channel.ts")).toBe("comments");
    expect(scanMode("scripts/harden/sync-merge.test.mjs")).toBeNull();
    expect(scanMode("scripts/harden/test-support/stub-gh-cooldown.sh")).toBeNull();
    expect(scanMode("CODEHARDEN-CHANGELOG.md")).toBeNull();
    expect(scanMode("scripts/harden/brand/README.md")).toBeNull();
    expect(scanMode("scripts/harden/brand/mark.svg")).toBeNull();
    expect(scanMode("scripts/harden/dashboard-preview/server.ts")).toBe("comments");
    expect(scanMode("apps/server/src/server.ts")).toBeNull();

    const sh =
      "#!/usr/bin/env bash\n# The workflow merges it on its next run.\necho 'the merge job'\n";
    expect(scan("scripts/harden/x.sh", sh).map((h) => h.line)).toEqual([2]);
    const ts = 'const a = "the release job";\n// The sync workflow releases after the merge.\n';
    expect(scan("packages/contracts/src/harden-x.ts", ts).map((h) => h.line)).toEqual([2]);
  });

  it("an allow entry excuses only its own file and line, and reports when it was used", () => {
    const allow = [
      { id: "wait-after-approval", file: "docs/a.md", pattern: /^History:/, reason: "history" },
    ];
    const line = "History: there were two waits.";
    const used = new Set();
    expect(filterAllowed(scan("docs/a.md", line), allow, used)).toEqual([]);
    expect(used.size).toBe(1);
    const unused = new Set();
    expect(filterAllowed(scan("docs/b.md", line), allow, unused)).toHaveLength(1);
    expect(
      filterAllowed(scan("docs/a.md", "Now there are two waits."), allow, unused),
    ).toHaveLength(1);
    expect(unused.size).toBe(0);
  });
});
