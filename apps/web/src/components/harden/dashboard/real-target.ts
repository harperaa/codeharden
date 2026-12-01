import type { DashboardActionKind, DashboardItem } from "@codeden/contracts";

/**
 * A development preview (a server with the Fake provider) can still hold real projects, signed in
 * to GitHub as its owner: there, every action asks first, and its confirm says first what real
 * thing it acts on (`docs/codeharden-dashboard.md`, "To look at it in Dev preview"). Never shown
 * in the demo data, and never needed in a normal install, whose page is plainly real.
 */

/** `owner/repo` from a GitHub pull request or issue address; null for anything else. */
export function repositoryOf(url: string | null | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const [owner, repo, kind] = parsed.pathname.split("/").filter(Boolean);
  if (!owner || !repo || (kind !== "pull" && kind !== "issues")) return null;
  return `${owner}/${repo}`;
}

const quoted = (title: string) => `"${title.length > 80 ? `${title.slice(0, 79)}…` : title}"`;

/**
 * The confirm's first line in a development preview with real projects: what this action does to
 * which real thing, from the item's own data (its pull request's or issue's address).
 */
export function realTargetLine(
  item: DashboardItem,
  action: DashboardActionKind,
  projectName: string | null,
): string {
  const project = projectName ? `project ${projectName}` : "this project";
  const repo =
    repositoryOf(item.pr?.url) ?? repositoryOf(item.links.find((l) => l.kind === "issue")?.url);
  const where = repo ?? project;
  switch (action) {
    case "merge":
      return item.pr
        ? `Real pull request: this merges ${repo ? `${repo}#${item.pr.number}` : `PR #${item.pr.number} of ${project}`} on GitHub.`
        : `Real pull request in ${project}: this merges it on GitHub.`;
    case "release_hold":
      return item.refs.issueNumber
        ? `Real issue: this takes the hold label off ${where}#${item.refs.issueNumber} on GitHub.`
        : `Real issue in ${project}: this takes its hold label off on GitHub.`;
    case "retry":
      return `Real work in ${where}: this runs ${quoted(item.title)} again, and its agent may push to GitHub.`;
    case "dismiss":
      return `Real item in ${where}: this dismisses ${quoted(item.title)}.`;
    case "take_recommendation":
      return `Real question in ${project}: this sends the answer to its agent now.`;
    case "approve":
      return `Real request in ${project}: this lets its agent go ahead now.`;
    case "deny":
      return `Real request in ${project}: this refuses it and tells its agent.`;
    case "approve_spec":
      return `Real spec in ${where}: this approves it and the builder starts on it.`;
    case "run_setup":
      return `Real project: this changes the setup commands of ${project}.`;
    case "delete_sandbox":
      return `Real sandbox: this deletes ${item.refs.sandbox?.name ?? "it"} by the archive rule.`;
    case "revoke_link":
      return `Real public link in ${project}: this closes it now.`;
    default:
      return `Real item in ${where}: this acts on it now.`;
  }
}
