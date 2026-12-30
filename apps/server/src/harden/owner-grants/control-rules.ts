import {
  AutonomyLevel,
  AutonomyMode,
  isFactoryMode,
  type OwnerGrantCover,
} from "@codeden/contracts";
import { ToolError } from "../../mcp/define";
import { at, type Doc, isDoc, same } from "./docs";

/**
 * What a change needs beyond `settings`, read from the values as they are and as they would be
 * (`docs/codeharden-owner-grants.md`, "What each change needs"). A change that lets work merge,
 * deploy, spend or act more freely needs the cover of that name, so a grant for settings never
 * grows into one for money or merges. What can't be told counts as the looser reading.
 */
export type Rule = (change: Doc, now: Doc) => OwnerGrantCover[];

const RANK: Record<AutonomyLevel, number> = { read_only: 0, supervised: 1, auto: 2, full: 3 };

/** A level's rank; one this list doesn't know is a person's to switch on. */
function rank(level: unknown): number {
  const known = AutonomyLevel.safeParse(level);
  if (known.success) return RANK[known.data];
  throw new ToolError(
    `The permission level ${JSON.stringify(level)} is switched on by a person only. Nothing was changed.`,
  );
}

/** Whether a permission level goes up. No level (it follows a default) counts as going up. */
export function raisesLevel(was: unknown, wanted: unknown): boolean {
  if (wanted === undefined || same(was ?? null, wanted)) return false;
  if (wanted === null) return true;
  const to = rank(wanted);
  return to > (was === null || was === undefined ? RANK.read_only : rank(was));
}

/** Every permission level set anywhere in `change`, checked against the one it replaces. */
export const levels: Rule = (change, now) => (levelRaised(change, now) ? ["approvals"] : []);

function levelRaised(change: Doc, now: unknown): boolean {
  let raised = false;
  for (const [key, value] of Object.entries(change)) {
    if (isDoc(value)) raised = levelRaised(value, at(now, key)) || raised;
    else if (key === "autonomy") raised = raisesLevel(at(now, key), value) || raised;
  }
  return raised;
}

/** Whether a number that bounds something goes up; none (null, unset or `none`) is no bound. */
function raisesLimit(was: unknown, wanted: unknown, none?: number): boolean {
  const bound = (v: unknown) =>
    typeof v === "number" && v !== none ? v : Number.POSITIVE_INFINITY;
  return bound(wanted) > bound(was);
}

const ON_THIS_COMPUTER = [
  "factoryAppPreview",
  "factoryCheckoutFollows",
  "antigravity",
  "antigravityWorkspaceConfig",
];

/** `PATCH /settings`. */
export const settingsRule: Rule = (change, now) => {
  const out: OwnerGrantCover[] = [];
  const wants = (...path: string[]) => at(change, ...path);
  if (wants("worktrees", "boxDeviceLogin") === true) {
    throw new ToolError("Sign-ins of agents are switched on by a person only.");
  }
  if (raisesLevel(at(now, "autonomy", "default"), wants("autonomy", "default"))) {
    out.push("approvals");
  }
  // Running where a person's files and sign-ins are, or by a repository's own agent config.
  const looser =
    ON_THIS_COMPUTER.some((k) => wants("harden", k) === true) ||
    (wants("worktrees", "remoteOnly") === "off" && at(now, "worktrees", "remoteOnly") !== "off");
  if (looser) out.push("approvals");
  const spends = ["monthlyUsd", "hourlyUsd"].some((k) => {
    const wanted = wants("worktrees", k);
    // Zero is no limit.
    return wanted !== undefined && raisesLimit(at(now, "worktrees", k), wanted, 0);
  });
  const more = ["maxRunners", "poolSize"].some((k) => {
    const wanted = wants("worktrees", k);
    return wanted !== undefined && raisesLimit(at(now, "worktrees", k), wanted);
  });
  const images = wants("imageGeneration", "dailyCap");
  const moreImages =
    (images !== undefined && raisesLimit(at(now, "imageGeneration", "dailyCap"), images)) ||
    wants("imageGeneration", "projects") !== undefined;
  if (spends || more || moreImages) out.push("budget");
  return out;
};

/** `PUT /usage/settings`: what counts as spent, and the budgets. */
export const usageRule: Rule = (change, now) =>
  ["budgets", "prices"].some((k) => k in change && !same(change[k], now[k])) ? ["budget"] : [];

/** `PATCH /projects/:id`. */
export const projectRule: Rule = (change, now) => {
  const backend = at(change, "execution", "backend");
  const toComputer = backend === "local" && at(now, "execution", "backend") !== "local";
  return [...levels(change, now), ...(toComputer ? (["approvals"] as const) : [])];
};

/** `PATCH /sessions/:id`: ending plan mode is what approving the plan does. */
export const sessionRule: Rule = (change, now) => [
  ...levels(change, now),
  ...(change.planMode === false && now.planMode === true ? (["approvals"] as const) : []),
];

/**
 * An automation switched on runs at the permission level it names. Full access needs
 * `approvals`; `levels` covers a level that is raised.
 */
export const automationOnRule: Rule = (change, now) => {
  const names = [change.action, now.action].map((a) => [
    at(a, "autonomy"),
    at(a, "policy", "autonomy"),
  ]);
  const wanted = names.flat().filter((l) => l !== undefined && l !== null);
  return wanted.some((l) => rank(l) >= RANK.full) ? ["approvals"] : [];
};

/** A changed automation: a raised level, and Full access for one that stays on with new work. */
export const automationEditRule: Rule = (change, now) => [
  ...new Set([
    ...levels(change, now),
    ...(now.enabled === true ? automationOnRule(change, now) : []),
  ]),
];

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** `PUT /projects/:id/autonomy`: `change` is only what was asked for, `now` the status's. */
export const factoryRule: Rule = (change, now) => {
  const out: OwnerGrantCover[] = [];
  const limit = (...path: string[]) => at(change, "limits", ...path);
  const was = (...path: string[]) => at(now, "limits", ...path);
  const tuning = (key: string) => at(change, "tuning", key);
  const wasTuning = (key: string) => at(now, "tuning", key);
  // Read as the route reads it, which still takes a mode's name from before.
  const running = (mode: unknown) => {
    const known = AutonomyMode.safeParse(mode);
    return known.success && isFactoryMode(known.data);
  };
  const starts = running(change.mode) && !running(now.mode);

  const autoMerge = limit("autoMerge") ?? was("autoMerge");
  const merges =
    // Auto-merge only counts in a factory mode, so starting one with it kept on switches it on.
    (autoMerge === true && (was("autoMerge") !== true || starts)) ||
    (limit("maxMergesPerDay") !== undefined &&
      raisesLimit(was("maxMergesPerDay"), limit("maxMergesPerDay"))) ||
    (limit("mergePolicy") === "fast" && was("mergePolicy") !== "fast") ||
    (tuning("requireCi") === false && wasTuning("requireCi") !== false) ||
    (tuning("reviews") === false && wasTuning("reviews") !== false) ||
    ["maxChangedLines", "maxChangedFiles"].some(
      (k) => tuning(k) !== undefined && raisesLimit(wasTuning(k), tuning(k)),
    );
  if (merges) out.push("merge");
  if (limit("allowDeploys") === true && was("allowDeploys") !== true) out.push("deploy");

  const paths = limit("protectedPaths");
  if (paths !== undefined && list(was("protectedPaths")).some((p) => !list(paths).includes(p))) {
    out.push("protected_areas");
  }

  const budgets = ["dailyBudget", "itemBudget"].some((budget) =>
    ["usd", "tokens"].some((unit) => {
      const wanted = limit(budget, unit);
      if (wanted === undefined) return false;
      // The first budget of a factory that starts is money too.
      return raisesLimit(was(budget, unit), wanted) || (starts && budget === "dailyBudget");
    }),
  );
  const scope = limit("budgetScope") === "factory" && was("budgetScope") === "project";
  if (budgets || scope) out.push("budget");

  const authors = list(limit("trustedAuthors")).some(
    (a) => !list(was("trustedAuthors")).includes(a),
  );
  const specs = tuning("specApproval") === false && wasTuning("specApproval") === true;
  const audit =
    tuning("auditCommand") !== undefined &&
    !same(tuning("auditCommand"), wasTuning("auditCommand"));
  if (authors || specs || audit) out.push("approvals");
  return out;
};

/** Items whose "resolved" decides nothing. */
const PLAIN_ITEMS = [
  "message",
  "run_failed",
  "triage",
  "conflict",
  "pr_review",
  "automation_result",
  "cleanup_failed",
  "storage_blocked",
];

/** `POST /inbox/:id/resolve`: what isn't a plain item is a decision (setup commands, a gate). */
export const inboxRule: Rule = (change, now) =>
  change.status === "dismissed" || PLAIN_ITEMS.includes(String(now.kind)) ? [] : ["approvals"];

/** Verification switched off: its checks no longer stand before a merge. */
export const verificationRule: Rule = (change, now) =>
  change.mode === false && now.mode !== false ? ["merge"] : [];
