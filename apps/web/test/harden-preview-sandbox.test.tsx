import {
  type DevPreviewProject,
  type DevPreviewServer,
  type DevPreviewState,
  devPreviewSessionKey,
  SECURE_FOUNDATION_NO_DEV_PREVIEW,
  type Session,
} from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DevPreviewBar } from "@/components/harden/dev-preview/bar";
import { DevServerRow } from "@/components/harden/dev-servers/row";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { makeSession } from "@/lib/api/mock/fixtures/helpers";
import { platform } from "@/lib/platform";
import { useLayoutStore } from "@/stores/layout";
import { renderWithClient } from "./utils";

/**
 * Cloud sandboxes phase C5: a session in a sandbox runs its preview there. The strip says where,
 * the question before anything is stored says where the commands will run, and the link opens
 * the session's browser panel (whose browser runs in the sandbox), never this computer's.
 */
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));
const navigate = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ history: { push: vi.fn() }, navigate }),
  Link: ({ children }: { children: unknown }) => children,
}));
beforeEach(() => {
  navigate.mockClear();
  useLayoutStore.setState({ rightTab: "diff", rightOpen: false });
});

const PROJECT = "p-storefront";
const agent: Session = makeSession({
  id: "s-checkout",
  projectId: PROJECT,
  role: "agent",
  status: "idle",
  provider: "claude",
  model: "opus",
  purpose: "Checkout",
  workKey: "issue:142",
});
const SANDBOX = { label: "Scripted sandboxes" };

const sandboxState = (over: Partial<DevPreviewState> = {}): DevPreviewState => ({
  key: devPreviewSessionKey(agent.id),
  kind: "session",
  projectId: PROJECT,
  sessionId: agent.id,
  status: "off",
  enabled: false,
  url: null,
  ports: [],
  message: null,
  logTail: [],
  startedAt: null,
  configured: true,
  unavailable: null,
  remote: false,
  base: null,
  sandbox: SANDBOX,
  ...over,
});
const view: DevPreviewProject = {
  projectId: PROJECT,
  config: null,
  suggestion: { command: "pnpm dev", prepareCommand: "pnpm install", reason: "a dev script" },
  recommended: null,
  baseBranch: "main",
  notice: null,
  remote: false,
};

function clientWith(api: Partial<CodeDenClient["devPreview"]>): CodeDenClient {
  const client = createMockClient();
  return {
    ...client,
    devPreview: { ...client.devPreview, ...api },
    secureFoundation: {
      ...client.secureFoundation,
      devPreview: async () => SECURE_FOUNDATION_NO_DEV_PREVIEW,
    },
  };
}

describe("a session's preview in its sandbox", () => {
  it("asks whether to run the commands in the session's sandbox, not on this computer", async () => {
    const confirmProject = vi.fn(async () => view);
    renderWithClient(
      <DevPreviewBar session={agent} />,
      clientWith({
        session: async () => sandboxState({ configured: false }),
        project: async () => view,
        confirmProject,
      }),
    );
    const toggle = await screen.findByTestId("dev-preview-switch");
    await waitFor(() => expect(toggle).toHaveProperty("disabled", false));
    fireEvent.click(toggle);
    const dialog = await screen.findByTestId("dev-preview-confirm");
    expect(screen.getByTestId("dev-preview-confirm-title").textContent).toBe(
      "Run these commands in this session's sandbox?",
    );
    expect(dialog.textContent).not.toContain("on this computer?");
    expect(screen.getByTestId("dev-preview-confirm-where").textContent).toContain(
      "runs in a sandbox (Scripted sandboxes)",
    );
    expect(dialog.textContent).toContain("pnpm dev");
    expect(confirmProject).not.toHaveBeenCalled();
  });

  it("says where it runs, and its link opens the session's browser panel", async () => {
    const openExternal = vi.spyOn(platform, "openExternal").mockImplementation(() => undefined);
    const openInSandbox = vi.fn(async () => ({
      cdpUrl: null,
      tabs: [],
      engine: "runner" as const,
    }));
    renderWithClient(
      <DevPreviewBar session={agent} />,
      clientWith({
        session: async () =>
          sandboxState({
            status: "running",
            enabled: true,
            url: "http://localhost:43100/",
            ports: [43100],
          }),
        openInSandbox,
      }),
    );
    expect((await screen.findByTestId("dev-preview-sandbox")).textContent).toContain(
      "in Scripted sandboxes",
    );
    const link = await screen.findByTestId("dev-preview-url");
    expect(link.getAttribute("data-place")).toBe("sandbox");
    expect(link.tagName).toBe("BUTTON");
    fireEvent.click(link);
    await waitFor(() => expect(openInSandbox).toHaveBeenCalledWith(agent.id));
    await waitFor(() => expect(useLayoutStore.getState().rightTab).toBe("browser"));
    expect(openExternal).not.toHaveBeenCalled();
    openExternal.mockRestore();
  });

  it("shows plainly that it ended with the sandbox's rollover", async () => {
    const message =
      "The sandbox's run was rolled over to a new one, which ended its dev server. Restart it to run it again.";
    renderWithClient(
      <DevPreviewBar session={agent} />,
      clientWith({
        session: async () => sandboxState({ status: "stopped", enabled: true, message }),
      }),
    );
    expect((await screen.findByTestId("dev-preview-message")).textContent).toBe(message);
    expect(screen.getByTestId("dev-preview-status").getAttribute("data-status")).toBe("stopped");
    expect(screen.getByTestId("dev-preview-restart")).toBeTruthy();
  });

  it("is listed on the Dev Servers page with its place, and opens in the session's panel", async () => {
    const openInSandbox = vi.fn(async () => ({
      cdpUrl: null,
      tabs: [],
      engine: "runner" as const,
    }));
    const server: DevPreviewServer = {
      state: sandboxState({ status: "running", enabled: true, url: "http://localhost:43100/" }),
      projectName: "Storefront",
      sessionTitle: "Checkout",
    };
    renderWithClient(
      <DevServerRow
        server={server}
        selected={false}
        stopping={false}
        failure={undefined}
        now={Date.now()}
        onSelect={() => undefined}
        onStop={() => undefined}
        onLog={() => undefined}
      />,
      clientWith({ openInSandbox }),
    );
    expect(screen.getByTestId("dev-preview-sandbox").textContent).toContain(
      "in Scripted sandboxes",
    );
    fireEvent.click(screen.getByTestId("dev-preview-url"));
    await waitFor(() => expect(openInSandbox).toHaveBeenCalledWith(agent.id));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
  });
});
