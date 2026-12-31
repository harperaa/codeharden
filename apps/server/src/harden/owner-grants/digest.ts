import type { OwnerGrant, Session } from "@codeden/contracts";
import type { OwnerGrants } from "./grants";

const CLOSE = "</codeden_status>";
/** Nothing in a line may look like one of the app's own tags. */
const plain = (text: string) => text.replace(/\s+/g, " ").replace(/</g, "‹");

const line = (g: OwnerGrant) =>
  `- ${g.id} · ${plain(g.purpose)} · covers ${g.covers.join(", ")} · ${g.projectIds ? `projects ${g.projectIds.join(", ")}` : "every project and the app"} · until ${g.expiresAt} · the owner said: "${plain(g.quote).slice(0, 300)}"`;

/**
 * A manager's status digest with the grants it holds, inside the digest's block, so a manager
 * woken later still knows what it was told to finish and that it needn't ask again.
 */
export function withOwnerGrants(grants: OwnerGrants, session: Session, digest: string): string {
  if (session.role === "agent") return digest;
  const held = grants.liveOf(
    session.role === "pm"
      ? { role: "pm", projectId: session.projectId ?? "" }
      : { role: "orchestrator" },
  );
  const at = digest.lastIndexOf(CLOSE);
  if (held.length === 0 || at === -1) return digest;
  const lines = [
    "Live owner grants (finish these without asking again; end each with end_owner_grant when done):",
    ...held.slice(0, 20).map(line),
  ];
  return `${digest.slice(0, at)}${lines.join("\n")}\n${digest.slice(at)}`;
}
