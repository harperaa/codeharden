import type { Project } from "@codeden/contracts";
import type { Admission } from "./admission";
import { isSync, ownershipOf } from "./facts";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";

/** What `verify_pull_request` did. */
export type RequestResult =
  | { kind: "started" | "joined"; runId: string; text: string }
  | { kind: "factory" | "refused"; text: string };

/**
 * `verify_pull_request` (`docs/codeharden-verification-mode.md`): one full run on the current
 * head, or the active run on it joined (the PM then gets its result too). A sync is never
 * verified here, and a factory item is answered with the factory's own checks.
 */
export async function requestRun(
  ctx: { ports: VerificationPorts; db: VerificationRecordDb; admission: Admission },
  project: Project,
  number: number,
  pmSessionId: string | null,
): Promise<RequestResult> {
  const { ports, db, admission } = ctx;
  const gh = ports.github;
  const projectId = project.id;
  if (!gh.isGithubProject(projectId))
    return {
      kind: "refused",
      text: "This project isn't on GitHub, so there is no pull request to verify.",
    };
  const status = db.status();
  if (status.state !== "ok")
    return { kind: "refused", text: `Verification can't run: ${status.reason}` };
  const read = await gh.read(projectId, number);
  if (read.state !== "open")
    return {
      kind: "refused",
      text: `#${number} is ${read.state}: only an open pull request is verified.`,
    };
  if (!read.headSha) return { kind: "refused", text: `#${number} has no head commit yet.` };
  const head = await gh.headChecks(projectId, read.headSha);
  if (isSync(read, head)) {
    return {
      kind: "refused",
      text: `#${number} is an upstream sync: it keeps its own path (the 48-hour quarantine, two reviews and the owner's decision) and is never verified here.`,
    };
  }
  const item = ports.factoryItem(projectId, number);
  if (item) {
    const lines = item.checks.map(
      (c) => `- ${c.name}: ${c.state}${c.detail ? `, ${c.detail.slice(0, 200)}` : ""}`,
    );
    return {
      kind: "factory",
      text: [
        `#${number} is the factory's "${item.title}" (stage ${item.stage}); the factory checks it. Its checks now:`,
        ...lines,
      ].join("\n"),
    };
  }
  const own = await ownershipOf(ports, project, read);
  const previous = db.runs({ projectId, prNumber: number }).at(-1) ?? null;
  const result = await admission.admit(project, read, {
    trigger: "request",
    requestedBy: { kind: "pm", ...(pmSessionId ? { sessionId: pmSessionId } : {}) },
    previousRunId: previous?.id ?? null,
    outside: !own.owned,
    owner: own.owned ? own.session : null,
    requester: pmSessionId,
  });
  const at = read.headSha.slice(0, 7);
  if (result.kind === "not_started") {
    return { kind: "refused", text: `#${number} wasn't verified: ${result.why}. Ask again.` };
  }
  if (result.kind === "joined") {
    return {
      kind: "joined",
      runId: result.run.id,
      text: `A verification of #${number} at ${at} is already running (run ${result.run.id}); its result comes to you when it ends.`,
    };
  }
  const outside = own.owned
    ? ""
    : ` It is an outside pull request (${own.why}): its reviewer only reads, in a sandbox, and its audit is skipped.`;
  return {
    kind: "started",
    runId: result.run.id,
    text: `Verifying #${number} at ${at} once (run ${result.run.id}); the result comes to you as one message.${outside}`,
  };
}
