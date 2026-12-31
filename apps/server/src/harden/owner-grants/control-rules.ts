import {
  AutonomyLevel,
  AutonomyMode,
  FactoryLimits,
  isFactoryMode,
  type OwnerGrantCover,
  reviewsEnabled,
  Settings,
} from "@codeden/contracts";
import { z } from "zod";
import { ToolError } from "../../mcp/define";
import { deepMerge } from "../../settings-store";
import { at, type Doc, isDoc, merged, same } from "./docs";

/**
 * What a change needs beyond `settings`, read from the values as they are and as they would be
 * (`docs/codeharden-owner-grants.md`, "What each change needs"). A change that lets work merge,
 * deploy, spend or act more freely needs the cover of that name, so a grant for settings never
 * grows into one for money or merges. What can't be told counts as the looser reading.
 */
export type Rule = (change: Doc, now: Doc) => OwnerGrantCover[];

const RANK: Record<AutonomyLevel, number> = {
  read_only: 0,
  supervised: 1,
  auto: 2,
  full: 3,
  unrestricted: 4,
};

/** The rank of a level a manager asks for; above Full, and one unknown here, is a person's. */
function rank(level: unknown): number {
  const known = AutonomyLevel.safeParse(level);
  if (known.success && RANK[known.data] <= RANK.full) return RANK[known.data];
  throw new ToolError(
    `The permission level ${JSON.stringify(level)} is switched on by a person only. Nothing was changed.`,
  );
}

/** Whether a permission level goes up. No level (it follows a default) counts as going up. */
export function raisesLevel(was: unknown, wanted: unknown): boolean {
  if (wanted === undefined || same(was ?? null, wanted)) return false;
  if (wanted === null) return true;
  const from = AutonomyLevel.safeParse(was);
  return rank(wanted) > (from.success ? RANK[from.data] : RANK.read_only);
}

/** What setting a level needs: `approvals` when it goes up, and its own cover for Full. */
function levelCovers(was: unknown, wanted: unknown): OwnerGrantCover[] {
  if (!raisesLevel(was, wanted)) return [];
  // No level follows a default that may be Full.
  return wanted === "full" || wanted === null ? ["approvals", "full_access"] : ["approvals"];
}

/** Every permission level set anywhere in `change`, checked against the one it replaces. */
export const levels: Rule = (change, now) => [...new Set(levelsIn(change, now))];

function levelsIn(change: Doc, now: unknown): OwnerGrantCover[] {
  return Object.entries(change).flatMap(([key, value]) => {
    if (isDoc(value)) return levelsIn(value, at(now, key));
    return key === "autonomy" ? levelCovers(at(now, key), value) : [];
  });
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
  const level = at(change, "autonomy", "default");
  if (level !== undefined) rank(level);
  // As the route saves it: a null takes a value away and brings its default back.
  const saved = settingsAs(deepMerge(now, change));
  const before = settingsAs(now);
  const pair = (...path: string[]) => [at(before, ...path), at(saved, ...path)] as const;
  const becomes = (value: unknown, ...path: string[]) => {
    const [was, is] = pair(...path);
    return is === value && was !== value;
  };
  if (becomes(true, "worktrees", "boxDeviceLogin")) {
    throw new ToolError("Sign-ins of agents are switched on by a person only.");
  }
  out.push(...levelCovers(...pair("autonomy", "default")));
  // Running where a person's files and sign-ins are, or by a repository's own agent config.
  const looser =
    ON_THIS_COMPUTER.some((k) => becomes(true, "harden", k)) ||
    becomes("off", "worktrees", "remoteOnly");
  if (looser) out.push("approvals");
  // Zero is no limit.
  const spends = ["monthlyUsd", "hourlyUsd"].some((k) => raisesLimit(...pair("worktrees", k), 0));
  const more = ["maxRunners", "poolSize"].some((k) => raisesLimit(...pair("worktrees", k)));
  const moreImages =
    raisesLimit(...pair("imageGeneration", "dailyCap")) ||
    !same(...pair("imageGeneration", "projects"));
  if (spends || more || moreImages) out.push("budget");
  return out;
};

function settingsAs(value: unknown): Doc {
  const parsed = Settings.safeParse(value);
  if (parsed.success) return parsed.data as unknown as Doc;
  throw new ToolError(`Those settings aren't valid: ${z.prettifyError(parsed.error)}`);
}

/** `PUT /usage/settings`: what counts as spent, and the budgets. */
export const usageRule: Rule = (change, now) =>
  ["budgets", "prices"].some((k) => k in change && !same(change[k], now[k])) ? ["budget"] : [];

/** `PATCH /projects/:id`. */
export const projectRule: Rule = (change, now) => {
  // Following Settings again may bring Unrestricted with it, which only a person switches on.
  if (change.autonomy === null && !same(now.autonomy ?? null, null)) {
    throw new ToolError(
      "A project follows the default permission level again by a person only. Nothing was changed: name the level (read_only, supervised, auto or full).",
    );
  }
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
 * An automation switched on runs at the permission level it names. Full needs the cover of that
 * name; `levels` covers a level that is raised.
 */
export const automationOnRule: Rule = (change, now) => {
  const names = [change.action, now.action].map((a) => [
    at(a, "autonomy"),
    at(a, "policy", "autonomy"),
  ]);
  const wanted = names.flat().filter((l) => l !== undefined && l !== null);
  return wanted.some((l) => rank(l) >= RANK.full) ? ["approvals", "full_access"] : [];
};

/** A changed automation: a raised level, and Full access for one that stays on with new work. */
export const automationEditRule: Rule = (change, now) => [
  ...new Set([
    ...levels(change, now),
    ...(now.enabled === true ? automationOnRule(change, now) : []),
  ]),
];

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A factory's limits as they are saved: what is left out or taken away is the default. */
function limitsAs(value: unknown): Doc {
  const saved = FactoryLimits.safeParse(value ?? {});
  if (saved.success) return saved.data;
  throw new ToolError(`Those limits aren't valid: ${z.prettifyError(saved.error)}`);
}

/**
 * `PUT /projects/:id/autonomy`: `change` is only what was asked for, `now` the status's. Judged
 * by the limits and the tuning as the route saves them, so a null that brings a default back
 * counts as that default.
 */
export const factoryRule: Rule = (change, now) => {
  const out: OwnerGrantCover[] = [];
  const nowLimits = limitsAs(now.limits);
  const saved = isDoc(change.limits)
    ? limitsAs(merged(isDoc(now.limits) ? now.limits : {}, change.limits, true))
    : nowLimits;
  const nowTuning = isDoc(now.tuning) ? now.tuning : {};
  const savedTuning = { ...nowTuning, ...(isDoc(change.tuning) ? change.tuning : {}) };
  const limit = (...path: string[]) => at(saved, ...path);
  const was = (...path: string[]) => at(nowLimits, ...path);
  const tuning = (key: string) => at(savedTuning, key);
  const wasTuning = (key: string) => at(nowTuning, key);
  // Reviews are off with the switch off and with 0 review rounds; what can't be told is on.
  const reviewed = (t: Doc) =>
    reviewsEnabled({
      reviews: t.reviews !== false,
      maxReviewRounds: typeof t.maxReviewRounds === "number" ? t.maxReviewRounds : 1,
    });
  // Read as the route reads it, which still takes a mode's name from before.
  const running = (mode: unknown) => {
    const known = AutonomyMode.safeParse(mode);
    return known.success && isFactoryMode(known.data);
  };
  const starts = running(change.mode) && !running(now.mode);

  const merges =
    // Auto-merge only counts in a factory mode, so starting one with it kept on switches it on.
    (limit("autoMerge") === true && (was("autoMerge") !== true || starts)) ||
    raisesLimit(was("maxMergesPerDay"), limit("maxMergesPerDay")) ||
    (limit("mergePolicy") === "fast" && was("mergePolicy") !== "fast") ||
    (tuning("requireCi") === false && wasTuning("requireCi") !== false) ||
    (reviewed(nowTuning) && !reviewed(savedTuning)) ||
    ["maxChangedLines", "maxChangedFiles"].some((k) => raisesLimit(wasTuning(k), tuning(k)));
  if (merges) out.push("merge");
  if (limit("allowDeploys") === true && was("allowDeploys") !== true) out.push("deploy");

  const paths = list(limit("protectedPaths"));
  if (list(was("protectedPaths")).some((p) => !paths.includes(p))) out.push("protected_areas");

  const budgets = ["dailyBudget", "itemBudget"].some((budget) =>
    ["usd", "tokens"].some(
      (unit) =>
        raisesLimit(was(budget, unit), limit(budget, unit)) ||
        // The first budget of a factory that starts, or may start later with it, is money too.
        (budget === "dailyBudget" &&
          limit(budget, unit) !== undefined &&
          ((starts && at(change, "limits", budget, unit) !== undefined) ||
            (!running(now.mode) && was(budget, unit) === undefined))),
    ),
  );
  const scope = limit("budgetScope") === "factory" && was("budgetScope") === "project";
  if (budgets || scope) out.push("budget");

  const known = list(was("trustedAuthors"));
  if (list(limit("trustedAuthors")).some((a) => !known.includes(a))) out.push("trusted_authors");
  const specs = tuning("specApproval") === false && wasTuning("specApproval") === true;
  const audit = !same(tuning("auditCommand") ?? null, wasTuning("auditCommand") ?? null);
  if (specs || audit) out.push("approvals");
  return out;
};

/**
 * A factory's kill switch released, or a paused one resumed, starts it again: with auto-merge on
 * that lets it merge.
 */
export const factoryStartsRule: Rule = (change, now) =>
  change.on === true || at(now, "limits", "autoMerge") === false ? [] : ["merge"];

/** Every factory started again: some of them may merge by themselves. */
export const factoriesStartRule: Rule = (change) => (change.on === true ? [] : ["merge"]);

/** Uncommitted or unpushed work is thrown away by a person only, whatever the grant. */
export const notForcedRule: Rule = (change) => {
  if (change.force === undefined || change.force === false) return [];
  throw new ToolError(
    "`force` throws away work that isn't committed or pushed, which only the owner does. Nothing was changed: save the work first, then leave `force` out.",
  );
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
