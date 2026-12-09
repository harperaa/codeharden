import type { VerificationModeView } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VerificationModeSwitch } from "@/components/harden/verification/mode-switch";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

/** The PM strip's Verification mode switch: off by default, a person's switch, blocked off a factory. */
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const view = (over: Partial<VerificationModeView> = {}): VerificationModeView => ({
  projectId: "p1",
  mode: false,
  active: false,
  blocked: null,
  record: null,
  ...over,
});

function clientWith(first: VerificationModeView) {
  const client = createMockClient();
  const set = vi.fn(async (_id: string, mode: boolean) => view({ mode, active: mode }));
  const dashboard = {
    ...client.dashboard,
    verificationMode: async () => first,
    setVerificationMode: set,
  };
  return { client: { ...client, dashboard } as CodeDenClient, set };
}

describe("Verification mode switch", () => {
  it("is off by default and switches on through the settings call", async () => {
    const { client, set } = clientWith(view());
    renderWithClient(<VerificationModeSwitch projectId="p1" />, client);
    const sw = await screen.findByTestId("verification-mode-switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", true));
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
  });

  const why = "Verification mode works only while the project is a software or dark factory.";

  it("is disabled with a short note and the full reason while the project isn't a factory", async () => {
    const { client, set } = clientWith(view({ blocked: why }));
    renderWithClient(<VerificationModeSwitch projectId="p1" />, client);
    const sw = await screen.findByTestId("verification-mode-switch");
    expect(sw).toHaveProperty("disabled", true);
    const note = screen.getByTestId("verification-mode-note");
    expect(note.textContent).toBe("Only in software or dark factory mode");
    expect(note.className).not.toMatch(/\btruncate\b/);
    expect(screen.getByTestId("verification-mode").getAttribute("title")).toBe(why);
    fireEvent.click(sw);
    expect(set).not.toHaveBeenCalled();
  });

  it("shows a stored 'on' outside a factory as off, and still lets a click turn it off", async () => {
    const { client, set } = clientWith(view({ mode: true, blocked: why }));
    renderWithClient(<VerificationModeSwitch projectId="p1" />, client);
    const sw = await screen.findByTestId("verification-mode-switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(sw).toHaveProperty("disabled", false);
    expect(screen.getByTestId("verification-mode").getAttribute("title")).toMatch(
      /still switched on/,
    );
    fireEvent.click(sw);
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", false));
    expect(set).not.toHaveBeenCalledWith("p1", true);
  });
});
