import { type GithubPrDetails, type InboxItem, localWorkUrl } from "@codeden/contracts";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { LiveEngine } from "@/components/den/live/engine";
import { decisionParts } from "@/components/den/window/decision";
import { PrDetailsView } from "@/components/github/pr-details";
import { LOCAL_WORK_HERE } from "@/components/harden/another-device";
import { InboxActions } from "@/components/inbox/inbox-actions";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

/**
 * Work kept on this computer is merged, closed and undone here: on another device a line stands in
 * place of those buttons. At the computer, and for a pull request on GitHub, nothing changes.
 */
const PR = "p-storefront:58";

async function clientOn(device: "here" | "elsewhere", patch: Partial<GithubPrDetails> = {}) {
  const client = createMockClient();
  const [status, pr] = await Promise.all([client.network.status(), client.github.pr(PR)]);
  client.network.status = async () => ({ ...status, remote: device === "elsewhere" });
  client.github.pr = async () => ({ ...pr, ...patch });
  return client;
}
const local = { undoneSha: null, failures: [] };
const button = (name: string) => screen.queryByRole("button", { name });

const show = async (device: "here" | "elsewhere", patch: Partial<GithubPrDetails>) => {
  renderWithClient(<PrDetailsView prId={PR} showSession={false} />, await clientOn(device, patch));
  await screen.findByTestId("pr-details");
};

describe("a pull request kept on this computer", () => {
  it("has a line in place of its buttons on another device", async () => {
    await show("elsewhere", { local });
    await screen.findByText(LOCAL_WORK_HERE);
    expect([button("Squash and merge"), button("Close")]).toEqual([null, null]);
  });

  it("has no Undo on another device once it merged", async () => {
    await show("elsewhere", { local, state: "merged" });
    await screen.findByText(LOCAL_WORK_HERE);
    expect(button("Undo merge")).toBeNull();
  });

  it("has its buttons at the computer", async () => {
    await show("here", { local });
    expect(button("Squash and merge")).toBeTruthy();
    expect(button("Close")).toBeTruthy();
    expect(screen.queryByText(LOCAL_WORK_HERE)).toBeNull();
  });

  it("isn't decided in the Den or the inbox on another device either", async () => {
    const page = { kind: "pull_request" as const, prId: PR, canMerge: true };
    const parts = decisionParts(
      { page, need: { question: "Merge it?" }, engine: {} as LiveEngine } as unknown as Parameters<
        typeof decisionParts
      >[0],
      { settle: async () => true, isBusy: false },
    );
    const den = renderWithClient(<div>{parts.foot}</div>, await clientOn("elsewhere", { local }));
    await screen.findByText(LOCAL_WORK_HERE);
    expect([button("Merge it"), button("Turn it down")]).toEqual([null, null]);
    den.unmount();

    const pr = { number: 58, url: localWorkUrl("p-storefront", 58) };
    const item = { id: "i1", kind: "pr_review", projectId: "p-storefront", pr } as InboxItem;
    renderWithClient(<InboxActions item={item} />, await clientOn("elsewhere"), {
      withRouter: true,
    });
    await screen.findByText(LOCAL_WORK_HERE);
    expect(button("Merge")).toBeNull();
    expect(button("Details")).toBeTruthy();
  });
});

describe("a pull request on GitHub", () => {
  it("can be merged from another device, as before", async () => {
    await show("elsewhere", {});
    expect(button("Squash and merge")).toBeTruthy();
    expect(screen.queryByText(LOCAL_WORK_HERE)).toBeNull();
  });
});
