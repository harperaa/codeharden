import type { DashboardItem } from "@codeden/contracts";
import type { OtherSpec, PrSpec } from "./harden-dashboard-scenario";

/**
 * The rest of the rich mock scenario's items (`harden-dashboard-items.ts` has the first): a sync,
 * a pull request whose Merge isn't offered (and why), an approval with everything the inbox card
 * shows, factory stops, a paused loop and a pull request the factory is still on.
 */
export function moreItems(make: {
  prItem: (s: PrSpec) => DashboardItem;
  otherItem: (s: OtherSpec) => DashboardItem;
}): DashboardItem[] {
  const { prItem, otherItem } = make;
  return [
    prItem({
      project: "p-notes",
      number: 61,
      kind: "sync_pull_request",
      title: "Upstream sync 2026-11-28",
      state: "ready",
      priority: "high",
      branch: "sync/2026-11-28",
      lines: [1840, 410, 63],
      sensitive: ["CI and release", "Dependencies"],
      confidence: [
        [
          ["checks_passed", "9 of 9 checks passed", 25],
          ["review_approved", "Approved by someone with write access", 20],
          ["mergeable", "Mergeable", 10],
          ["size_3", "2250 lines changed", -20],
          ["sensitive", "Touches CI and release, Dependencies", -16],
          ["author_trusted", "Author is trusted", 10],
        ],
        0,
        [{ id: "sync", label: "An upstream-sync pull request: the owner decides", limit: 10 }],
      ],
      risk: [
        [
          ["size_3", "2250 lines changed", 30],
          ["many_files", "63 files changed", 10],
          ["sensitive", "Touches CI and release, Dependencies", 24],
        ],
        0,
        [{ id: "sync", label: "An upstream-sync pull request: the owner decides", limit: 80 }],
      ],
      summary: [
        "The upstream sync up to the newest commit out of quarantine. The second review approved it; it waits for the owner's decision, which a session carries out with the documented merge script.",
        "Take upstream's changes up to the quarantined commit.",
        "Many files across the app.",
        "Capped: syncs are decided by the owner.",
        "Capped at 10: never merged from here.",
        "See the second review's report before deciding.",
      ],
      actions: ["sync_decision", "open"],
      ageH: 40,
      need: "The owner's decision",
    }),
    prItem({
      project: "p-notes",
      number: 15,
      title: "Document the export command",
      state: "ready",
      lines: [44, 3, 1],
      confidence: [
        [
          ["checks_passed", "2 of 2 checks passed", 25],
          ["review_approved", "Approved by someone with write access", 20],
          ["mergeable", "Mergeable", 10],
          ["size_0", "47 lines changed", 10],
          ["docs_only", "Documentation only", 10],
          ["author_trusted", "Author is trusted", 10],
        ],
        0,
        [],
      ],
      risk: [[["docs_only", "Documentation only", -15]], 0, []],
      summary: [
        "Adds a page for the export command with two examples. Documentation only.",
        "Document export.",
        "Docs only.",
        "Very low.",
        "High.",
        "None.",
      ],
      source: "facts",
      actions: ["merge", "open"],
      ageH: 5,
    }),
    prItem({
      project: "p-billing",
      number: 79,
      title: "Add CSV export for invoices",
      state: "ready",
      author: "new-contributor",
      checks: [4, 0, 0],
      review: "approved",
      lines: [210, 40, 4],
      confidence: [
        [
          ["checks_passed", "4 of 4 checks passed", 25],
          ["review_approved", "Approved by someone with write access", 20],
          ["mergeable", "Mergeable", 10],
          ["size_1", "250 lines changed", 0],
          ["tests", "Source changes come with tests", 10],
          ["author_untrusted", "Author new-contributor is not trusted", -20],
        ],
        0,
        [{ id: "untrusted", label: "The author is not trusted", limit: 25 }],
      ],
      risk: [
        [
          ["size_1", "250 lines changed", 10],
          ["author_untrusted", "Author is not trusted", 15],
        ],
        0,
        [{ id: "untrusted", label: "The author is not trusted", limit: 65 }],
      ],
      summary: [
        "PR #79 adds a CSV export to the invoices list, streaming rows so large accounts don't time out. All checks pass and a maintainer approved it, but the author is new to the project.",
        "Let finance teams export invoices for their own books.",
        "The invoices page and one new read-only endpoint.",
        "Low-medium: read-only, but it formats customer data for download.",
        "Capped at 25 by the author: a person decides whether to trust them.",
        "Check which columns are exported and who may call the endpoint.",
      ],
      actions: ["merge", "open"],
      acks: [
        {
          id: "untrusted_author",
          reason: "The author, new-contributor, is not on the project's trusted list.",
          confirm: "I trust new-contributor for this change",
        },
      ],
      ageH: 9,
    }),
    otherItem({
      id: "inbox:approve-deploy-key",
      project: "p-billing",
      kind: "approval",
      title: "Write ~/.ssh/config to add a deploy key host",
      state: "waiting",
      priority: "high",
      need: "Decide it in the inbox",
      actions: ["answer", "open"],
      labels: { answer: "Open in Inbox" },
      rowNote:
        "Not approved from here: the request isn't a plain command, or its options don't offer Allow once.",
      ageH: 0.3,
      question: {
        questionId: "req-deploy-key",
        text: 'Write a file\nWhy it was flagged: writes outside the worktree\nWorking folder: /work/billing\nPaths: ~/.ssh/config\nTool: write_file; input: {"path":"~/.ssh/config","append":"Host deploy\\n  IdentityFile ~/.ssh/deploy"}',
        options: ["Allow for the session", "Deny"],
        needsInbox: false,
        fromRole: "agent",
      },
      summary: [
        "The agent wants to add a host entry to your SSH config so it can push with a deploy key.",
        "Push release tags from the session.",
        "Your SSH config for every program on this computer.",
        "A change outside the project: read it in the inbox before allowing it.",
      ],
    }),
    otherItem({
      id: "factory:p-mobile:offline",
      project: "p-mobile",
      kind: "factory_stopped",
      title: "Offline mode",
      state: "failed",
      need: "Retry or dismiss: stopped without a pull request",
      actions: ["retry", "dismiss", "open"],
      ageH: 12,
      summary: [
        "The factory stopped the offline-mode work after the builder couldn't make the sync queue's tests pass.",
        "Let the app work without a connection.",
        "Mobile app only.",
        "The same test failed in three rounds.",
      ],
    }),
    otherItem({
      id: "inbox:loop-paused",
      project: "p-mobile",
      kind: "blocker",
      title: "Factory loop paused after 3 failed merge checks in a row",
      state: "waiting",
      priority: "high",
      need: "Look at the failures, then resume the factory",
      actions: ["open", "dismiss"],
      ageH: 6,
      summary: [
        "The mobile factory paused itself: three merges in a row failed their checks on main.",
        "Get the factory running again.",
        "No new mobile work starts until it resumes.",
        "Main may be broken.",
      ],
    }),
    prItem({
      project: "p-mobile",
      number: 203,
      title: "Cache images on device",
      state: "in_progress",
      needsYou: false,
      priority: "low",
      checks: [3, 0, 2],
      review: "none",
      lines: null,
      confidence: [
        [
          ["checks_pending", "2 of 5 checks still running", 0],
          ["size_unknown", "Changed files not read yet", -5],
        ],
        0,
        [
          { id: "checks_missing", label: "No check passed, or checks still running", limit: 40 },
          { id: "files_unread", label: "Changed files not read yet", limit: 50 },
        ],
      ],
      risk: [[["size_unknown", "Changed files not read yet", 10]], 0, []],
      summary: [
        "The factory is still reviewing this pull request; checks are running.",
        "Faster image loads.",
        "Mobile app.",
        "Not known until the files are read.",
        "Checks still running.",
        "None yet.",
      ],
      source: "facts",
      actions: ["open"],
      rowNote:
        "Merge isn't offered here: no check passed, or checks still running; its changed files aren't read yet.",
      ageH: 2,
    }),
  ];
}
