import {
  DASHBOARD_NO_PROJECT,
  type DashboardAction,
  type DashboardActionKind,
  type DashboardItemKind,
  type DashboardItemState,
  type DashboardLink,
  type DashboardMergeAck,
  type DashboardPriority,
  type DashboardQuestionFacts,
  type DashboardRecommendation,
  hardenDocsUrl,
} from "@codeden/contracts";
import type { Draft } from "./draft";
import type { PrFacts } from "./facts";
import { prNeedsYou, prState } from "./facts";
import { mergeAcknowledgements, mergeBlockers, mergeNote } from "./merge-rule";

/**
 * A draft's state, need, priority, actions, links and question (`docs/codeharden-dashboard.md`,
 * "Actions and their guards"). Pure, from the draft and what was read for it.
 */

export interface Shape {
  state: DashboardItemState;
  needsYou: boolean;
  priority: DashboardPriority;
  need: string | null;
  actions: DashboardAction[];
  links: DashboardLink[];
  question: DashboardQuestionFacts | null;
  recommendation: DashboardRecommendation | null;
  /** Why an expected action isn't offered (`DashboardItem.note`). */
  note?: string | null;
  /** What a merge asks the person to acknowledge (`DashboardItem.mergeAcknowledgements`). */
  mergeAcknowledgements?: DashboardMergeAck[];
}

const LABELS: Record<DashboardActionKind, string> = {
  merge: "Merge",
  sync_decision: "Decide",
  answer: "Answer",
  take_recommendation: "Take recommendation",
  approve: "Approve",
  deny: "Deny",
  retry: "Retry",
  dismiss: "Dismiss",
  approve_spec: "Approve spec",
  release_hold: "Release hold",
  run_setup: "Run them",
  open: "Open",
  delete_sandbox: "Delete",
  revoke_link: "Revoke link",
};
const CONFIRMS: ReadonlySet<DashboardActionKind> = new Set([
  "delete_sandbox",
  "revoke_link",
  "merge",
  "take_recommendation",
  "approve",
  "deny",
  "dismiss",
  "approve_spec",
  "release_hold",
  "run_setup",
]);

/**
 * Actions in order; the first one marked primary is the row's button. `labels` renames one where
 * the row needs other words ("Open pull request", "Open in Inbox").
 */
function actions(
  kinds: Array<DashboardActionKind | null | false>,
  primary: DashboardActionKind | null,
  labels: Partial<Record<DashboardActionKind, string>> = {},
) {
  const seen = new Set<DashboardActionKind>();
  const out: DashboardAction[] = [];
  for (const kind of kinds) {
    if (!kind || seen.has(kind)) continue;
    seen.add(kind);
    out.push({
      kind,
      label: labels[kind] ?? LABELS[kind],
      primary: kind === primary,
      confirm: CONFIRMS.has(kind),
    });
  }
  return out.sort((a, b) => Number(b.primary) - Number(a.primary));
}

export { isSyncDecisionQuestion, questionOf } from "./questions";

/** Where a sandbox's hold is lifted and its records repaired (this computer only). */
export const SANDBOX_SETTINGS_PATH = "/settings/sandboxes";
/** The key prefix of a row that says a sandbox record can't be read. */
export const SANDBOX_RECORDS_KEY = "sandbox-records:";
/** Items decided in Settings › Sandboxes: Open leads there. */
const SETTINGS_KINDS: ReadonlySet<DashboardItemKind> = new Set([
  "security_hold",
  "sandbox_must_stop",
  "sandbox_kept",
  "sandbox_spending",
]);
const REPAIR_NEED =
  "Repair the record in Settings › Sandboxes on the computer running the app; until then sandbox sessions can't go on";

function links(draft: Draft, syncQuestion: string | null): DashboardLink[] {
  const out: DashboardLink[] = [];
  if (SETTINGS_KINDS.has(draft.kind)) {
    out.push({ kind: "settings", label: "Settings › Sandboxes", to: SANDBOX_SETTINGS_PATH });
  }
  const pr = draft.pr ?? null;
  const prUrl = pr?.url ?? draft.prRef?.url ?? null;
  const prNumber = pr?.number ?? draft.prRef?.number ?? null;
  if (prUrl && prNumber) out.push({ kind: "pr", label: `PR #${prNumber}`, url: prUrl });
  if (draft.issue)
    out.push({ kind: "issue", label: `Issue #${draft.issue.number}`, url: draft.issue.url });
  if (draft.sessionId)
    out.push({ kind: "session", label: "Session", to: `/sessions/${draft.sessionId}` });
  const inboxId = syncQuestion ?? draft.inbox?.id ?? null;
  if (inboxId)
    out.push({
      kind: "inbox",
      label: syncQuestion ? "The decision" : "In the inbox",
      to: `/inbox?item=${encodeURIComponent(inboxId)}`,
    });
  const factoryId = draft.factory?.itemId ?? draft.held?.itemId ?? null;
  if (factoryId) {
    out.push({
      kind: "factory_item",
      label: "Factory item",
      to: `/projects/${draft.projectId}/factory/${factoryId}`,
    });
  }
  if (draft.kind === "sync_pull_request") {
    out.push({
      kind: "docs",
      label: "How a sync is decided",
      url: `${hardenDocsUrl("codeharden-sync-cooldown.md")}#the-owners-decision`,
    });
  }
  if (draft.projectId !== DASHBOARD_NO_PROJECT) {
    out.push({ kind: "project", label: "Project", to: `/projects/${draft.projectId}` });
  }
  return out;
}

const PR_PRIORITY: Partial<Record<DashboardItemState, DashboardPriority>> = {
  failing: "high",
  conflicts: "high",
  changes_requested: "high",
  ready: "normal",
  waiting: "normal",
};

/** The shape of a pull request item. `facts` is null when only its reference is known. */
export function prShape(
  draft: Draft,
  facts: PrFacts | null,
  factoryWorking: boolean,
  syncQuestion: string | null,
  securityHold = false,
): Shape {
  const need = draft.factory?.label ?? null;
  const factoryRetry = draft.factory?.need === "retry";
  if (!facts) {
    return {
      state: "waiting",
      needsYou: true,
      priority: draft.priority ?? "normal",
      need: need ?? "Review the pull request",
      actions: actions([draft.inbox ? "dismiss" : null, "open"], "open"),
      links: links(draft, null),
      question: null,
      recommendation: null,
    };
  }
  const state = prState(facts, factoryWorking && !draft.factory);
  const needsYou = prNeedsYou(facts, state) || draft.factory !== null;
  if (facts.sync) {
    return {
      state,
      needsYou: true,
      priority: "high",
      need: syncQuestion ? "The owner's decision: answer it in the inbox" : "The owner's decision",
      actions: actions(["sync_decision", "open"], "sync_decision"),
      links: links(draft, syncQuestion),
      question: null,
      recommendation: null,
    };
  }
  // Two tiers (`merge-rule.ts`): never offered (the row leads to the pull request and says why),
  // or offered, behind an acknowledgement of each reason a person can judge. The action route
  // enforces the same, from the same item.
  const blockers = mergeBlockers(facts, state, { securityHold });
  const mayMerge = blockers.length === 0;
  const acks = mayMerge ? mergeAcknowledgements(facts) : [];
  const primary: DashboardActionKind = factoryRetry ? "retry" : mayMerge ? "merge" : "open";
  return {
    state,
    needsYou,
    priority: draft.priority ?? (needsYou ? (PR_PRIORITY[state] ?? "low") : "low"),
    need:
      need ??
      (state === "ready"
        ? `Review and merge PR #${facts.shown.number}`
        : state === "waiting"
          ? facts.shown.checks.passed === 0
            ? "No check passed: review it yourself"
            : "GitHub hasn't said it merges cleanly yet"
          : null),
    actions: actions(
      [factoryRetry && "retry", mayMerge && "merge", "open", draft.inbox ? "dismiss" : null],
      primary,
      // A merge that asks for acknowledgements says so on its button.
      { open: "Open pull request", ...(acks.length ? { merge: "Merge…" } : {}) },
    ),
    links: links(draft, null),
    question: null,
    recommendation: null,
    note: mergeNote(blockers),
    mergeAcknowledgements: acks,
  };
}

const OTHER_PRIORITY: Partial<Record<string, DashboardPriority>> = {
  question: "high",
  approval: "high",
  held_issue: "low",
};

/** The shape of every item that isn't a pull request. */
export function otherShape(
  draft: Draft,
  question: DashboardQuestionFacts | null,
  recommendation: DashboardRecommendation | null,
  approval: { approve: boolean; deny: boolean } | null = null,
): Shape {
  const fromInbox = draft.inbox !== null;
  const unreadableRecord = draft.key.startsWith(SANDBOX_RECORDS_KEY);
  const base = {
    needsYou: draft.kind !== "held_issue",
    priority: draft.priority ?? OTHER_PRIORITY[draft.kind] ?? "normal",
    need: draft.factory?.label ?? null,
    links: links(draft, null),
    question,
    recommendation,
  };
  switch (draft.kind) {
    case "question":
      return {
        ...base,
        state: "waiting",
        need: base.need ?? "Answer the agent's question",
        actions: actions(
          [recommendation && "take_recommendation", "answer", "open"],
          recommendation ? "take_recommendation" : "answer",
        ),
      };
    case "approval": {
      // Approve and Deny only for a plain command approval whose own options offer them; any
      // other request (a file write, a link to open, a tool's input) is decided on the inbox's
      // full card.
      const approve = approval?.approve === true;
      const deny = approval?.deny === true;
      return {
        ...base,
        state: "waiting",
        need: approve ? "Approve or deny what the agent asks" : "Decide it in the inbox",
        actions: actions(
          [approve && "approve", deny && "deny", "answer", "open"],
          approve ? "approve" : "answer",
          { answer: "Open in Inbox" },
        ),
        note: approve
          ? null
          : "Not approved from here: the request isn't a plain command, or its options don't offer Allow once.",
      };
    }
    case "failed_run":
      return {
        ...base,
        state: "failed",
        need: "Retry or dismiss",
        actions: actions(["retry", "dismiss", "open"], "retry"),
      };
    case "factory_stopped":
      return { ...base, state: "failed", actions: actions(["retry", "dismiss", "open"], "retry") };
    case "spec": {
      const version = draft.factory?.specVersion ?? null;
      return {
        ...base,
        state: "waiting",
        need: base.need ?? "Approve the spec",
        actions: actions(
          [version && draft.factory ? "approve_spec" : null, "open"],
          version && draft.factory ? "approve_spec" : "open",
        ),
      };
    }
    case "setup_change":
      return {
        ...base,
        state: "waiting",
        // Allowing them is decided in the inbox, which shows the exact command list; the
        // dashboard never records that consent from a summary (`run_setup` is not offered).
        need: "Read the changed setup commands, then allow them or not",
        actions: actions(["answer", "dismiss", "open"], "answer"),
      };
    case "conflict":
    case "triage":
      return {
        ...base,
        state: "waiting",
        need: "Decide in the inbox",
        actions: actions(["answer", "open"], "answer"),
      };
    case "held_issue":
      return {
        ...base,
        state: "held",
        need: draft.held?.reason ?? "Held out of the factory",
        actions: actions(["release_hold", "open"], "release_hold"),
      };
    // Lifting a hold and repairing the records are this computer's alone, in Settings: the
    // dashboard leads there and offers nothing that would look like it lifts (not even the
    // notice's dismiss, which lifts nothing).
    case "security_hold":
      return {
        ...base,
        state: "held",
        priority: "high",
        need: unreadableRecord
          ? REPAIR_NEED
          : "Check the refs on GitHub, then lift the hold in Settings › Sandboxes on the computer running the app",
        actions: actions(["open"], "open"),
      };
    case "sandbox_must_stop": {
      // A stop still in progress is the app's work; once one failed (or the record can't be
      // read), it waits on a person.
      const stuck = draft.priority === "high";
      return {
        ...base,
        state: stuck ? "failed" : "in_progress",
        needsYou: stuck,
        priority: stuck ? "high" : "low",
        need: unreadableRecord
          ? REPAIR_NEED
          : stuck
            ? "Make sure the sandbox stops: the app keeps trying; if it can't, stop it with the provider"
            : "The app is stopping it",
        actions: actions(["open"], "open"),
      };
    }
    case "sandbox_kept":
      return {
        ...base,
        state: "waiting",
        priority: "normal",
        need: "Delete it, or recover the work its clone may hold",
        actions: actions(["delete_sandbox", "open"], "delete_sandbox"),
      };
    case "sandbox_spending":
      return {
        ...base,
        state: "failed",
        priority: "high",
        need: "Raise the cap or settle the month in Settings › Sandboxes; no new sandbox starts there until then",
        actions: actions(["open"], "open"),
      };
    case "public_link":
      return {
        ...base,
        state: "in_progress",
        // A link a person made, which closes by itself: shown, not counted.
        needsYou: false,
        priority: "low",
        need: "Revoke it when nobody needs the preview any more",
        actions: actions(["revoke_link", "open"], "revoke_link"),
      };
    default:
      return {
        ...base,
        state: draft.factory ? "failed" : "waiting",
        need: base.need ?? draft.inbox?.title ?? null,
        actions: actions([fromInbox && "dismiss", "open"], "open"),
      };
  }
}
