import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createMockClient } from "@/lib/api/mock";
import { NewSessionPage } from "@/routes/new-session";
import { SessionPage } from "@/routes/session";
import { renderWithClient } from "./utils";

/**
 * Empty (non-forked) session transcript greets with "Hi" (#32); New session draft unchanged.
 */
describe("empty session transcript greeting (#32)", () => {
  it("shows Hi as the empty session title and keeps the no-messages hint", async () => {
    // s-pm-billing has no transcript fixture, so ThreadView renders the empty slot.
    renderWithClient(<SessionPage sessionId="s-pm-billing" />, createMockClient(), {
      withRouter: true,
    });
    await waitFor(() => expect(screen.getByText("Hi")).toBeTruthy());
    expect(screen.getByText(/No messages yet/)).toBeTruthy();
    expect(screen.getByText(/Describe the task/)).toBeTruthy();
  });

  it("leaves the New session draft empty title as New session", async () => {
    renderWithClient(<NewSessionPage projectId="p-storefront" />, createMockClient(), {
      withRouter: true,
    });
    await screen.findByTestId("new-session");
    // The draft is titled "New session" (in the header and the empty state, or, from upstream
    // 0.7.21 on, once), never greeted with "Hi".
    expect(screen.getAllByText("New session").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Hi")).toBeNull();
  });
});
