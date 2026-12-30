import { type GithubPr, githubPrId, type OwnerGrantCover } from "@codeden/contracts";
import { z } from "zod";
import { defineTool, type ServerToolContext, ToolError } from "../../mcp/define";
import { asTool } from "../../mcp/tools/factory/shared";
import { githubProject } from "../../mcp/tools/shared/helpers";
import type { AppServices } from "../../services/container";
import { trustedLogins } from "../../services/factory/trust";
import { type PrFacts, prFacts, prState } from "../dashboard/facts";
import { changedPathsOf } from "../dashboard/files";
import { mergeAcknowledgements, mergeBlockers } from "../dashboard/merge-rule";
import { holdReader } from "../dashboard/rollup-parts";
import { servicesDeps } from "../dashboard/services-deps";
import { informChange } from "./inform";
import { ciPassedForMerge } from "./merge-ci";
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
  const pr = await services.github.getPrStatus(projectId, number);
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
    instruction?: string | undefined;
    grantId?: string | undefined;
  },
  ctx: ServerToolContext,
) {
  const { services } = ctx;
  const { ownerGrants } = services.orchestration;
  const { number, head } = input;
  const manager = ownerGrants.manager(ctx);
  const project = githubProject(services, managedProject(services, manager, input.projectId));
  const need = (covers: OwnerGrantCover[]) => ({ projectId: project.id, covers });
  // Nothing is read from GitHub for a manager who may not merge at all.
  ownerGrants.authorize(ctx, need(["merge"]), input);

  const { facts, blockers, pr } = await readFacts(services, project.id, number, head);
  if (facts.sync) {
    throw new ToolError(
      `#${number} brings upstream commits. A sync is merged only by the documented procedure (docs/codeharden-sync-cooldown.md, scripts/harden/sync-merge.sh) on the owner's yes for that head, never here.`,
    );
  }
  if (blockers.length > 0) {
    throw new ToolError(`#${number} isn't merged: ${blockers.join("; ")}. Nothing was changed.`);
  }
  const acks = mergeAcknowledgements(facts);
  const protectedFiles = acks.some((a) => a.id === "protected_files");
  const authority = ownerGrants.authorize(
    ctx,
    need(protectedFiles ? ["merge", "protected_areas"] : ["merge"]),
    input,
  );
  const { author } = facts.shown;
  if (!facts.trustedAuthor && !names(authority.quote, number, author)) {
    throw new ToolError(
      `#${number} is by ${author ?? "an unknown author"}, who isn't on the project's trusted list, and the owner's words name neither the pull request (#${number}) nor its author (with the @). Nothing was merged. Tell the owner.`,
    );
  }
  // Our own gate: GitHub may let an administrator's merge past the branch's protection.
  const passed = await ciPassedForMerge(services, pr);
  // The head goes along, so GitHub refuses too when it moves now. Never an admin override.
  const done = await services.github.mergePr(githubPrId(project.id, number), {
    method: facts.mergeMethod,
    sha: head,
  });
  if (!done.merged) throw new ToolError(`GitHub did not merge #${number}.`);
  informChange(services.inbox, authority, {
    what: `Merged #${number} into ${pr.baseBranch}`,
    lines: [
      `${pr.title} (${project.name}) into ${pr.baseBranch}, at ${head.slice(0, 12)}, with ${passed} CI ${passed === 1 ? "check" : "checks"} passed.`,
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
    "Merge a pull request for the owner, at exactly the head you looked at. Only in a turn the owner's own message started, with their words in `instruction`, or under a live grant that covers merging (changes to protected or sensitive files need protected areas too). It reads GitHub now and refuses a moved head, a failed, missing or running check, a head whose CI didn't really run, conflicts, requested changes, a draft, a hold and an upstream sync. There is no override: fix the reason, then call it again.",
  roles: ["orchestrator", "pm"],
  scope: "global",
  input: z.object({
    projectId: z.string().min(1).optional().describe("The project (a PM: leave out)"),
    number: z.int().positive(),
    head: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .describe("The full head commit you reviewed (get_pr_status)"),
    ...claimFields,
  }),
  handler: (input, ctx) => asTool(() => merge(input, ctx)),
});
