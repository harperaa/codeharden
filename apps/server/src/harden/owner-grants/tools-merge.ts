import { type GithubPr, githubPrId, type OwnerGrantCover, redactSecrets } from "@codeden/contracts";
import { z } from "zod";
import { defineTool, type ServerToolContext, ToolError } from "../../mcp/define";
import { asTool } from "../../mcp/tools/factory/shared";
import { projectFor } from "../../mcp/tools/shared/helpers";
import type { AppServices } from "../../services/container";
import { trustedLogins } from "../../services/factory/trust";
import { type PrFacts, prFacts, prState } from "../dashboard/facts";
import { changedPathsOf } from "../dashboard/files";
import { mergeAcknowledgements, mergeBlockers } from "../dashboard/merge-rule";
import { holdReader } from "../dashboard/rollup-parts";
import { servicesDeps } from "../dashboard/services-deps";
import { verificationOf } from "../verification/routes";
import { actedFor } from "./acted";
import { informChange } from "./inform";
import { ciPassedForMerge } from "./merge-ci";
import {
  gateOf,
  type OverrideInput,
  verifiedForMerge,
  withoutPendingVerification,
} from "./merge-verified";
import { managedProject } from "./targets";
import { claimFields } from "./tools-changes";

/**
 * `merge_pull_request`: a manager merges a pull request for the owner. It is the Dashboard's
 * Merge with the owner's instruction in place of their click: the same facts, read from GitHub
 * now, and the same rule (`dashboard/merge-rule.ts`). A red or running check, a moved head, a
 * conflict, requested changes, a hold or an upstream sync refuse it whoever asked.
 */

/** Everything the merge rule reads, fresh from GitHub, for exactly this head. */
async function readFacts(
  services: AppServices,
  projectId: string,
  number: number,
  head: string,
): Promise<{ facts: PrFacts; blockers: string[]; pr: GithubPr }> {
  const deps = servicesDeps(services);
  // Whether verification is waited for is the gate's to say (`merge-verified.ts`), not its status's.
  const pr = withoutPendingVerification(await services.github.getPrStatus(projectId, number));
  if (pr.state === "merged") throw new ToolError(`#${number} is merged already.`);
  if (pr.state === "closed") throw new ToolError(`#${number} is closed.`);
  const moved = (now: string | null) =>
    new ToolError(
      `#${number} has another head now (${now ?? "unknown"}). Nothing was merged: look at what was pushed, then name the new head.`,
    );
  if (pr.headSha !== head) throw moved(pr.headSha ?? null);
  const read = await deps.prFiles(projectId, number);
  if (read.headSha !== head) throw moved(read.headSha);
  const factory = deps.factory(projectId);
  const facts = prFacts({
    pr,
    files: {
      at: deps.now().toISOString(),
      ...changedPathsOf(read.files),
      ...(read.labels ? { labels: read.labels } : {}),
      ...(read.quarantine !== undefined ? { quarantine: read.quarantine } : {}),
      ...(read.quarantineForeign ? { quarantineForeign: true as const } : {}),
      ...(read.changedFiles !== undefined ? { reported: read.changedFiles } : {}),
      ...(read.mergeMethod ? { mergeMethod: read.mergeMethod } : {}),
      ...(read.defaultBranch ? { defaultBranch: read.defaultBranch } : {}),
    },
    factory,
    trusted: trustedLogins({ trustedAuthors: factory.trustedAuthors }, await deps.viewerLogin()),
    hardenedFork: deps.hardenedFork?.(projectId) ?? false,
    now: deps.now(),
  });
  let sandboxes: Awaited<ReturnType<typeof deps.sandboxes>> = null;
  let failed = false;
  try {
    sandboxes = await deps.sandboxes();
  } catch {
    failed = true;
  }
  const state = prState(facts, factory.activePrs.has(number));
  const hold = holdReader(sandboxes, failed)(pr.sessionId ?? null);
  return { facts, blockers: mergeBlockers(facts, state, { hold }), pr };
}

/** "not #12", "all except #12 and #13": what follows in the sentence isn't named. */
const LEFT_OUT =
  /(?:\b(?:not|never|except|without|skip|leave|but no|other than|apart from|instead of|excluding)\b|n't\b)/;

/**
 * Whether the owner's words name the pull request or its author, and not to leave it out. A
 * number alone may be anything, and so may a word that is also someone's login: it needs its @.
 */
export function names(quote: string, number: number, author: string | null): boolean {
  const login = author?.toLowerCase();
  return quote
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .split(/[.!?;\n](?:\s|$)/)
    .some((sentence) => {
      const numbered = sentence.matchAll(/(?:#|\/pull\/|\b(?:pr|merge|pull request) )(\d+)\b/g);
      const at = sentence.matchAll(/(?<![\w@/.-])@([a-z0-9][a-z0-9-]*(?:\[bot\])?)/g);
      const found = [
        ...[...numbered].filter((m) => Number(m[1]) === number),
        ...[...at].filter((m) => m[1] === login),
      ];
      return found.some((m) => !LEFT_OUT.test(sentence.slice(0, m.index)));
    });
}

async function merge(
  input: {
    projectId?: string | undefined;
    number: number;
    head: string;
    verificationOverride?: OverrideInput | undefined;
    instruction?: string | undefined;
    grantId?: string | undefined;
  },
  ctx: ServerToolContext,
) {
  const { services } = ctx;
  const { ownerGrants } = services.orchestration;
  const { number, head } = input;
  const manager = ownerGrants.manager(ctx);
  const project = projectFor(services, managedProject(services, manager, input.projectId));
  if (project.kind !== "github") {
    throw new ToolError(
      `${project.name} isn't on GitHub, so its pull requests have no CI to go by: the owner decides on them, on the project's Work tab.`,
    );
  }
  const need = (covers: OwnerGrantCover[]) => ({ projectId: project.id, covers });
  // Nothing is read from GitHub for a manager who may not merge at all.
  ownerGrants.authorize(ctx, need(["merge"]), input);

  const { facts, blockers, pr } = await readFacts(services, project.id, number, head);
  if (facts.sync) {
    throw new ToolError(
      `#${number} brings upstream commits. A sync is merged only by the documented procedure (docs/codeharden-sync-cooldown.md, scripts/harden/sync-merge.sh) on the owner's yes for that head, never here.`,
    );
  }
  const gate = gateOf(services, pr, head);
  if (gate.state === "wait") blockers.push(gate.why);
  if (blockers.length > 0) {
    throw new ToolError(`#${number} isn't merged: ${blockers.join("; ")}. Nothing was changed.`);
  }
  const acks = mergeAcknowledgements(facts);
  const protectedFiles = acks.find((a) => a.id === "protected_files");
  // Verification counts topics and the project's own areas too, not only files.
  const stopped = gate.state === "broken" && gate.needs.length > 0 ? gate.why : null;
  const covers: OwnerGrantCover[] =
    protectedFiles || stopped ? ["merge", "protected_areas"] : ["merge"];
  // Our own gate: GitHub may let an administrator's merge past the branch's protection.
  const passed = await ciPassedForMerge(services, pr);
  // After everything that waits for GitHub: the owner may have ended the grant meanwhile.
  const authorized = () => {
    try {
      return ownerGrants.authorize(ctx, need(covers), input);
    } catch (error) {
      if (covers.length === 1 || !(error instanceof ToolError)) throw error;
      const files = facts.ackFiles.slice(0, 5).map((f) => f.path);
      const more = facts.ackFileCount - files.length;
      throw new ToolError(
        `#${number} isn't merged: ${stopped ?? `it changes protected or sensitive files: ${files.join(", ")}${more > 0 ? ` and ${more} more` : ""}`}. ${error.message}`,
      );
    }
  };
  const authority = authorized();
  if (authority.leftOut.includes(number)) {
    throw new ToolError(
      `The owner said to leave #${number} out, so it isn't merged. Nothing was changed.`,
    );
  }
  const { author } = facts.shown;
  if (!facts.trustedAuthor && !names(authority.quote, number, author)) {
    throw new ToolError(
      `#${number} is by ${author ?? "an unknown author"}, who isn't on the project's trusted list, and the owner's words name neither the pull request (#${number}) nor its author (with the @). Nothing was merged. Tell the owner.`,
    );
  }
  // Asked last, so what verification found while GitHub answered counts too.
  const verified = verifiedForMerge(services, pr, head, input.verificationOverride, covers);
  // The head goes along, so GitHub refuses too when it moves now. Never an admin override.
  const mergeNow = () =>
    services.github.mergePr(githubPrId(project.id, number), {
      method: facts.mergeMethod,
      sha: head,
    });
  const done = verified.override
    ? await verificationOf(services).managerMerges.run(
        { projectId: project.id, number, head },
        { reason: redactSecrets(verified.override), through: actedFor(authority) },
        mergeNow,
      )
    : { ...(await mergeNow()), recorded: true };
  if (!done.merged) throw new ToolError(`GitHub did not merge #${number}.`);
  informChange(services.inbox, authority, {
    what: `Merged #${number} into ${pr.baseBranch}`,
    lines: [
      `${pr.title} (${project.name}) into ${pr.baseBranch}, at ${head.slice(0, 12)}, with ${passed} CI ${passed === 1 ? "check" : "checks"} passed.`,
      ...(verified.note ? [verified.note] : []),
      ...(done.recorded ? [] : ["The Verification page's record couldn't be written."]),
      ...acks.map((a) => a.reason),
      ...(protectedFiles ? [`Files: ${facts.ackFiles.map((f) => f.path).join(", ")}`] : []),
    ],
    projectId: project.id,
  });
  return {
    merged: number,
    into: pr.baseBranch,
    commit: done.sha,
    noted: acks.map((a) => a.reason),
  };
}

export const mergePullRequest = defineTool({
  name: "merge_pull_request",
  description:
    "Merge a pull request for the owner, at exactly the head you looked at. Only in a turn the owner's own message started, with their words in `instruction`, or under a live grant that covers merging (changes to protected or sensitive files need protected areas too). It reads GitHub now and refuses a moved head, a failed, missing or running check, a head whose CI didn't really run, conflicts, requested changes, a draft, a hold and an upstream sync. While the project's verification is on, it waits for a passed verification of that head; only when verification itself couldn't finish, or stopped for protected areas the owner's words cover, does it take `verificationOverride`. There is no other override: fix the reason, then call it again.",
  roles: ["orchestrator", "pm"],
  scope: "global",
  input: z.object({
    projectId: z.string().min(1).optional().describe("The project (a PM: leave out)"),
    number: z.int().positive(),
    head: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .describe("The full head commit you reviewed (get_pr_status)"),
    verificationOverride: z
      .object({
        reason: z.string().trim().min(10).max(300).describe("Why it can't wait, for the record"),
        reviewSessionId: z
          .string()
          .min(1)
          .optional()
          .describe(
            "The finished session that reviewed this head independently; its last message ends with the line APPROVED <head>",
          ),
      })
      .optional()
      .describe("Only after a refusal of this tool asked for it"),
    ...claimFields,
  }),
  handler: (input, ctx) => asTool(() => merge(input, ctx)),
});
