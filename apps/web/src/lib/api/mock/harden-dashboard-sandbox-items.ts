import { DASHBOARD_NO_PROJECT, type DashboardItem } from "@codeden/contracts";
import type { OtherSpec } from "./harden-dashboard-scenario";

/** The rich mock scenario's cloud sandbox rows: made-up sessions, sandboxes and backends. */
export function sandboxMockItems(make: {
  otherItem: (s: OtherSpec) => DashboardItem;
}): DashboardItem[] {
  const settings = {
    kind: "settings" as const,
    label: "Settings › Sandboxes",
    to: "/settings/sandboxes",
  };
  const session = (id: string) => ({
    kind: "session" as const,
    label: "Session",
    to: `/sessions/${id}`,
  });
  const project = (id: string) => ({
    kind: "project" as const,
    label: "Project",
    to: `/projects/${id}`,
  });
  const row = (
    s: OtherSpec,
    links: DashboardItem["links"],
    refs: Partial<DashboardItem["refs"]> = {},
  ): DashboardItem => {
    const item = make.otherItem(s);
    return { ...item, links, refs: { ...item.refs, inboxItemId: null, ...refs } };
  };
  return [
    row(
      {
        id: "sandbox-hold:s-hold",
        project: "p-billing",
        kind: "security_hold",
        title: "A sandbox session of example/billing is held by a security notice",
        state: "held",
        priority: "high",
        need: "Check the refs on GitHub, then lift the hold in Settings › Sandboxes on the computer running the app",
        actions: ["open"],
        ageH: 1,
        summary: [
          "A tag changed while the session's sandbox was pushing, and the app's own push doesn't explain it. The session is held: its turn was stopped and nothing it asks for goes through.",
          "Find out who moved refs/tags/v2.4.0.",
          "The session can't push, answer or open a pull request until the hold is lifted.",
          "If nobody you know moved the tag, treat the sandbox's token as used for it.",
        ],
      },
      [settings, session("s-hold"), project("p-billing")],
      { sessionId: "s-hold" },
    ),
    row(
      {
        id: "sandbox-stop:vercel-sandbox:sbx-7f2a",
        project: "p-storefront",
        kind: "sandbox_must_stop",
        title: "Sandbox sbx-7f2a must stop, and its stop failed",
        state: "failed",
        priority: "high",
        need: "Make sure the sandbox stops: the app keeps trying; if it can't, stop it with the provider",
        actions: ["open"],
        ageH: 2,
        summary: [
          "A credential rule at the provider's proxy couldn't be confirmed removed, so the sandbox must stop. Three stops failed with the provider's API answering 503.",
          "Get the sandbox stopped.",
          "Nothing reaches it while it is in the record; it may still cost compute.",
          "Stop it with the provider if the app's retries keep failing.",
        ],
      },
      [settings, project("p-storefront")],
      { sandbox: { backend: "vercel-sandbox", name: "sbx-7f2a" } },
    ),
    row(
      {
        id: "sandbox-kept:vercel-sandbox:sbx-31c9",
        project: "p-notes",
        kind: "sandbox_kept",
        title: "Sandbox sbx-31c9 is kept: its session is archived",
        state: "waiting",
        need: "Delete it, or recover the work its clone may hold",
        actions: ["delete_sandbox", "open"],
        ageH: 50,
        summary: [
          "The session was archived while its clone held two commits that were never pushed, so the archive rule kept the sandbox. It is stopped.",
          "Recover the commits or let them go.",
          "Its disk costs storage while it is kept.",
          "Delete checks the clone again and keeps it if the work is still there.",
        ],
      },
      [settings, project("p-notes")],
      { sandbox: { backend: "vercel-sandbox", name: "sbx-31c9" } },
    ),
    row(
      {
        id: "sandbox-spend:vercel-sandbox",
        project: DASHBOARD_NO_PROJECT,
        kind: "sandbox_spending",
        title: "Vercel reached its monthly spending cap",
        state: "failed",
        priority: "high",
        need: "Raise the cap or settle the month in Settings › Sandboxes; no new sandbox starts there until then",
        actions: ["open"],
        ageH: 3,
        summary: [
          "Vercel reached its monthly spending cap: $50.40 of $50.00 this month (estimated). No new sandbox or turn starts there until next month.",
          "Decide whether to raise the cap.",
          "Sessions placed on Vercel wait.",
          "The figure is an estimate from the app's own ledger.",
        ],
      },
      [settings],
    ),
    row(
      {
        id: "public-link:s-preview",
        project: "p-storefront",
        kind: "public_link",
        title: "A public link to a sandbox preview is open",
        state: "in_progress",
        priority: "low",
        needsYou: false,
        need: "Revoke it when nobody needs the preview any more",
        actions: ["revoke_link", "open"],
        ageH: 0.5,
        summary: [
          "A link to the checkout preview was made for a design review and closes by itself in 40 minutes.",
          "Share the preview.",
          "Anyone with the link can reach the preview until it closes.",
          "Revoke it once the review is done.",
        ],
      },
      [session("s-preview"), project("p-storefront")],
      { sessionId: "s-preview" },
    ),
  ];
}
