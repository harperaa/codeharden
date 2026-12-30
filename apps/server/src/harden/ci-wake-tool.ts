import { type GithubPr, WakeOnChecksInput } from "@codeden/contracts";
import { defineTool, ToolError } from "../mcp/define";
import { inGithubProject } from "../mcp/tools/github/available";
import { agentSessionOf } from "../mcp/tools/shared/helpers";
import { checksOutcome, hardenWithoutVerification } from "./ci-checks";
import { canWake, ciWakeOf, type HardenCiWake } from "./ci-wake";

/** `wake_on_checks`: hear when a pull request's checks pass, instead of polling for it. */
export const wakeOnChecks = defineTool({
  name: "wake_on_checks",
  description:
    "Wake an agent session when the CI checks of its open pull request pass, so it can end its turn instead of polling. For an agent: your own session and pull request. For a project manager: pass `sessionId`. Answers at once when the checks have already finished. A failure wakes the session without asking (at most three times per pull request), so don't relay one.",
  roles: ["agent", "pm"],
  scope: "project",
  isAvailable: inGithubProject,
  input: WakeOnChecksInput,
  handler: async (input, { services, projectId, sessionId, role }) => {
    const isPm = role === "pm";
    if (isPm && !input.sessionId) throw new ToolError("Pass the `sessionId` to wake");
    if (!isPm && input.sessionId && input.sessionId !== sessionId) {
      throw new ToolError("You can only ask for your own session; leave `sessionId` out");
    }
    const id = isPm ? input.sessionId : sessionId;
    if (!id) throw new ToolError("This call belongs to no session");
    const session = agentSessionOf(services, id, projectId);
    if (!canWake(session)) {
      throw new ToolError(`That session is ${session.archivedAt ? "archived" : session.status}`);
    }
    const github = services.github;
    const number =
      github.data.prs(projectId, "open").find((p) => p.sessionId === session.id)?.number ??
      session.pr?.number;
    if (!number) throw new ToolError("That session has no open pull request yet");

    const pr = hardenWithoutVerification(await github.getPrStatus(projectId, number));
    if (pr.state !== "open" && pr.state !== "draft") return `#${number} is ${pr.state}.`;
    const wake = ciWakeOf(services);
    const done = await finished(pr, wake);
    if (done) return done;
    wake.ask(session.id, number, isPm ? "pm" : "session");
    const whom = isPm ? "The session is" : "You are";
    const none = pr.checks.total === 0 ? " No check has been reported for it yet." : "";
    return `${whom} woken once the checks of #${number} pass, or fail.${none}${isPm ? "" : " End your turn now; don't poll."}`;
  },
});

/** The answer when there is nothing to wait for: CI failed, or passed by the wake's own rule. */
async function finished(pr: GithubPr, wake: HardenCiWake): Promise<string | null> {
  const outcome = checksOutcome(pr);
  if (!outcome) return null;
  const head = pr.headSha?.slice(0, 7);
  if (outcome === "quiet") {
    const passed = await wake.passedNow(pr);
    return passed === null
      ? null
      : `The checks of #${pr.number} already passed on ${head} (all ${passed}).`;
  }
  const names = pr.checks.checks
    .filter((c) => c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion))
    .map((c) => c.name);
  return `The checks of #${pr.number} already failed on ${head}: ${names.join(", ") || "GitHub did not say which"}.`;
}
