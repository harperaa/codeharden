import {
  DASHBOARD_LOCAL_ONLY_ACTIONS,
  DASHBOARD_NAVIGATION_ACTIONS,
  type DashboardActionRequest,
  type DashboardActionResult,
  type DashboardItem,
  type DashboardMergeAckId,
} from "@codeden/contracts";
import { conflict, forbidden, notFound } from "../../services/errors";
import type { DashboardActPort } from "./deps";

/**
 * Carry out one action on one item (`docs/codeharden-dashboard.md`, "Actions and their guards").
 * `item` is rebuilt from the current data for every request, so an action is taken only when the
 * item offers it now; each one is the same function the existing route calls, with its guards,
 * plus the dashboard's own: a merge pins the head the person saw, an upstream sync is never
 * merged here, a recommendation must be the one shown and a spec the version shown.
 */
export async function runAction(
  act: DashboardActPort,
  item: DashboardItem | undefined,
  req: DashboardActionRequest,
  remote: boolean,
): Promise<DashboardActionResult> {
  if (!item) throw notFound("That item isn't on the dashboard any more.", "not_found");
  if (remote && DASHBOARD_LOCAL_ONLY_ACTIONS.includes(req.action)) {
    throw forbidden("This can only be done on the computer running the app.", "this_computer_only");
  }
  if (req.action === "merge" && item.kind === "sync_pull_request") {
    throw conflict(
      "An upstream-sync pull request is merged only on the owner's decision, by the documented procedure (docs/codeharden-sync-cooldown.md), never from here.",
      "sync_no_merge",
    );
  }
  const offered = item.actions.some((a) => a.kind === req.action);
  if (!offered || DASHBOARD_NAVIGATION_ACTIONS.includes(req.action)) {
    throw conflict(
      "That action isn't offered for this item now. Reload the dashboard.",
      "not_offered",
    );
  }
  const inboxId = item.refs.inboxItemId;
  const factoryId = item.refs.factoryItemId;
  switch (req.action) {
    case "merge": {
      const pr = item.pr;
      if (!pr) throw conflict("This item has no pull request.", "not_offered");
      if (!req.head)
        throw conflict("A merge names the head commit it was decided on.", "head_required");
      if (!pr.headSha || pr.headSha !== req.head) {
        throw conflict(
          `PR #${pr.number} has a new head since you looked. Nothing was merged; look again.`,
          "head_changed",
        );
      }
      // What the merge was decided on (checks, review, mergeability) must be what the person
      // saw: a check that went red or a review asking for changes at the same head stops it.
      if (!req.seen || req.seen !== pr.fingerprint) {
        throw conflict(
          `PR #${pr.number} changed since you looked (its checks, reviews or mergeability). Nothing was merged; look again.`,
          "state_changed",
        );
      }
      // Never merged from here with a failed or missing check, changes requested or conflicts,
      // whatever the page offered.
      const why =
        pr.checks.failed > 0
          ? "a check failed"
          : pr.checks.passed === 0 || pr.checks.pending > 0
            ? "no check has passed, or checks are still running"
            : pr.reviewDecision === "changes_requested"
              ? "changes were requested"
              : pr.mergeable === "conflicting"
                ? "it conflicts with its base"
                : null;
      if (why) {
        throw conflict(`PR #${pr.number} isn't merged from here: ${why}.`, "merge_blocked");
      }
      // Each reason a person can judge (protected or sensitive paths, an untrusted author, a
      // very large change, no tests) must be acknowledged: exactly the set computed now for this
      // head and fingerprint, not one more or one less.
      const needed = [...new Set((item.mergeAcknowledgements ?? []).map((a) => a.id))].sort();
      const given = [...new Set(req.acknowledged ?? [])].sort();
      if (
        needed.join(",") !== given.join(",") ||
        (req.acknowledged ?? []).length !== given.length
      ) {
        throw conflict(
          needed.length
            ? `PR #${pr.number} needs you to acknowledge exactly: ${needed.join(", ")}. Nothing was merged; look again.`
            : `PR #${pr.number} needs no acknowledgement now. Nothing was merged; look again.`,
          "acknowledge_required",
        );
      }
      // GitHub refuses too when the head moved after this check (`sha`).
      // As the confirm said: a merge commit unless the repository allows only another method.
      const res = await act.merge(item.projectId, pr.number, req.head, pr.mergeMethod ?? "merge");
      if (!res.merged) throw conflict("GitHub did not merge the pull request.", "not_merged");
      // Verification's record keeps what a person vouched for (an `acknowledge` override); a
      // record that can't take it never undoes or hides the merge.
      if (given.length > 0) {
        try {
          act.acknowledged?.(item.projectId, pr.number, req.head, given as DashboardMergeAckId[]);
        } catch {
          // Recorded on a best-effort basis: the merge already happened.
        }
      }
      return { ok: true, message: `Merged PR #${pr.number}.` };
    }
    case "take_recommendation": {
      const rec = item.recommendation;
      if (!rec || !inboxId)
        throw conflict("This question has no recommendation now.", "not_offered");
      if (req.recommendation !== rec.option) {
        throw conflict(
          "The recommendation isn't the one you saw any more. Nothing was answered; look again.",
          "recommendation_changed",
        );
      }
      await act.resolveInbox(inboxId, {
        status: "resolved",
        response: { kind: "answer", answers: { [rec.questionId]: [rec.option] } },
      });
      return { ok: true, message: `Answered: ${rec.option}` };
    }
    case "approve":
    case "deny": {
      if (!inboxId) throw conflict("This item has no request to answer.", "not_offered");
      await act.resolveInbox(inboxId, {
        status: "resolved",
        response: { kind: "approval", decision: req.action === "approve" ? "allow_once" : "deny" },
      });
      return { ok: true, message: req.action === "approve" ? "Approved once." : "Denied." };
    }
    case "retry": {
      if (item.kind === "failed_run" && inboxId) {
        await act.retryInbox(inboxId);
        return { ok: true, message: "Started again." };
      }
      if (!factoryId) throw conflict("This item can't be retried from here.", "not_offered");
      await act.retryFactory(item.projectId, factoryId);
      return { ok: true, message: "The factory takes it up again." };
    }
    case "dismiss": {
      if (inboxId) {
        await act.resolveInbox(inboxId, { status: "dismissed" });
        return { ok: true, message: "Dismissed." };
      }
      if (!factoryId) throw conflict("This item can't be dismissed from here.", "not_offered");
      await act.dismissFactory(item.projectId, factoryId);
      return { ok: true, message: "Dismissed." };
    }
    case "approve_spec": {
      const version = item.refs.specVersion;
      if (!factoryId || !version) throw conflict("No spec waits for approval.", "not_offered");
      if (req.specVersion !== version) {
        throw conflict(
          "The spec was revised since you looked. Nothing was approved.",
          "spec_changed",
        );
      }
      await act.approveSpec(item.projectId, factoryId, version);
      return { ok: true, message: "Spec approved; the builder implements it." };
    }
    case "release_hold": {
      const issue = item.refs.issueNumber;
      if (!issue) throw conflict("This item has no issue.", "not_offered");
      await act.releaseHold(item.projectId, issue);
      return { ok: true, message: `Released the hold on #${issue}.` };
    }
    case "run_setup": {
      if (!inboxId) throw conflict("This item has no setup change.", "not_offered");
      await act.resolveInbox(inboxId, { status: "resolved" });
      return { ok: true, message: "New worktrees run these setup commands from now on." };
    }
    case "delete_sandbox": {
      const sandbox = item.refs.sandbox;
      if (!sandbox) throw conflict("This item has no sandbox.", "not_offered");
      // The Sandboxes page's Delete, never forced: a clone holding work that isn't pushed (or
      // that can't be checked) is kept, and the answer says so.
      const outcome = await act.deleteSandbox(sandbox.backend, sandbox.name);
      if (outcome.status === "removed") return { ok: true, message: `Deleted ${sandbox.name}.` };
      if (outcome.status === "none") {
        return { ok: true, message: outcome.message ?? `${sandbox.name} has nothing to delete.` };
      }
      if (outcome.status === "kept_changes") {
        return {
          ok: true,
          message:
            outcome.message ??
            `${sandbox.name} was kept: its clone may hold work that isn't pushed. Delete it from Settings › Sandboxes to force it.`,
        };
      }
      throw conflict(outcome.message ?? `${sandbox.name} couldn't be deleted.`, "not_deleted");
    }
    case "revoke_link": {
      const sessionId = item.refs.sessionId;
      if (!sessionId) throw conflict("This item has no link.", "not_offered");
      await act.revokeLink(sessionId, remote);
      return { ok: true, message: "The public link is revoked." };
    }
    default:
      throw conflict("That action isn't offered for this item now.", "not_offered");
  }
}
