import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { ProviderSignInSection } from "@/components/harden/sandboxes/provider-sign-in";
import {
  CAPTURE_QUIET_MS,
  type TokenCapture,
  tokenCapturingClient,
} from "@/components/harden/sandboxes/token-capture";
import { type CodeDenClient, useClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { mockHardenSandboxesApi } from "@/lib/api/mock/harden-sandboxes";
import { mockSignInApi, mockSignInState } from "@/lib/api/mock/harden-sign-in";
import type { TerminalChannel, TerminalEvent } from "@/lib/api/types";
import { renderWithClient } from "./utils";

/**
 * The "Make one…" terminal hands the token `claude setup-token` printed to the Set… dialog, and
 * Set… tidies a token pasted over two lines. The terminal is a stand-in channel fed output shaped
 * like the CLI's (colours, the token hard-wrapped); every token is fake.
 */

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn() }),
);
vi.mock("sonner", () => ({ toast }));

/** A terminal channel the test feeds; `killed` once the page ends it. */
interface FakeChannel extends TerminalChannel {
  emit(data: string): void;
  event(event: TerminalEvent): void;
  killed: boolean;
}
function fakeChannel(): FakeChannel {
  const data = new Set<(d: string) => void>();
  const events = new Set<(e: TerminalEvent) => void>();
  const channel: FakeChannel = {
    killed: false,
    write: () => undefined,
    resize: () => undefined,
    onData: (l) => {
      data.add(l);
      return () => data.delete(l);
    },
    onEvent: (l) => {
      events.add(l);
      return () => events.delete(l);
    },
    close: () => undefined,
    kill: () => {
      channel.killed = true;
    },
    emit: (d) => {
      for (const l of [...data]) l(d);
    },
    event: (e) => {
      for (const l of [...events]) l(e);
    },
  };
  return channel;
}

// The page's terminal, without xterm: it opens a channel through the client it is given, as the
// real one does, and kills it when it goes (an ephemeral terminal).
vi.mock("@/components/on-demand", () => ({
  TerminalView: ({ command }: { command?: string }) => {
    const client = useClient();
    useEffect(() => {
      const channel = client.openTerminal({ sessionId: null, command });
      const off = channel.onData(() => undefined);
      return () => {
        off();
        channel.kill();
      };
    }, [client, command]);
    return <div data-testid="terminal" />;
  },
}));

const TOKEN = `sk-ant-oat01-${"FAKE-token-for-tests-only_".repeat(4)}`.slice(0, 108);
const yellow = (text: string) => `\u001b[33m${text}\u001b[39m`;
/** The CLI's success screen with the token cut at `width` columns. */
const screenWith = (token: string, width = 80) =>
  [
    "\u001b[32m✓\u001b[39m Long-lived authentication token created",
    "",
    "Your OAuth token (valid for 1 year):",
    "",
    ...(token.match(new RegExp(`.{1,${width}}`, "g")) ?? []).map(yellow),
    "",
    "\u001b[2mStore this token securely. You won't be able to see it again.\u001b[22m",
    "",
  ].join("\r\n");

let channel: FakeChannel;
let setSignIn: Mock<CodeDenClient["hardenSandboxes"]["setSignIn"]>;
beforeEach(() => {
  vi.clearAllMocks();
  channel = fakeChannel();
});
afterEach(() => vi.useRealTimers());

function render() {
  const api = { ...mockHardenSandboxesApi(), ...mockSignInApi(mockSignInState()) };
  setSignIn = vi.fn(api.setSignIn);
  const base = createMockClient();
  const client: CodeDenClient = {
    ...base,
    openTerminal: () => channel,
    hardenSandboxes: { ...api, setSignIn },
  };
  renderWithClient(<ProviderSignInSection />, client, { withRouter: true });
}

async function openMakeTerminal() {
  const claude = within(await screen.findByTestId("sign-in-provider-claude"));
  fireEvent.click(claude.getByTestId("sign-in-make"));
  fireEvent.click(await screen.findByTestId("sign-in-make-run"));
  await screen.findByTestId("terminal");
}

describe("the token from the Make one… terminal", () => {
  it("fills Set… with the token, masked, and closes the terminal", async () => {
    render();
    await openMakeTerminal();
    const text = `$ claude setup-token\r\n${screenWith(TOKEN)}\r\n$ `;
    act(() => {
      // In pieces, as a terminal's output arrives; the second line of the token comes last.
      channel.emit(text.slice(0, 200));
      channel.emit(text.slice(200));
      channel.event({ type: "exited", exitCode: 0 });
    });
    const input = (await screen.findByTestId("sandbox-credential-value")) as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.value).toBe(TOKEN);
    const notice = screen.getByTestId("sandbox-credential-notice").textContent ?? "";
    expect(notice).toContain(
      "Token captured from the terminal (108 characters, starts with sk-ant-oat): check it and press Save.",
    );
    expect(notice).not.toContain(TOKEN.slice(10));
    expect(screen.queryByTestId("sign-in-make-dialog")).toBeNull();
    expect(channel.killed).toBe(true);

    fireEvent.click(screen.getByTestId("sandbox-credential-save"));
    await waitFor(() =>
      expect(setSignIn).toHaveBeenCalledWith("claude", "subscription-token", TOKEN),
    );
    expect(toast.success).toHaveBeenCalledWith("Subscription token saved in the keychain");
    for (const call of [...toast.success.mock.calls, ...toast.error.mock.calls]) {
      expect(JSON.stringify(call)).not.toContain(TOKEN.slice(13));
    }
  });

  it("says so and fills nothing when what was printed can't be a whole token", async () => {
    render();
    await openMakeTerminal();
    act(() => {
      channel.emit(screenWith(TOKEN.slice(0, 24)));
      channel.event({ type: "exited", exitCode: 0 });
    });
    expect((await screen.findByTestId("sign-in-make-unreadable")).textContent).toContain(
      "couldn't be read whole",
    );
    expect(screen.queryByTestId("sandbox-credential-value")).toBeNull();
  });
});

describe("a pasted credential", () => {
  it("joins a token pasted over two lines and says what was removed", async () => {
    render();
    const claude = within(await screen.findByTestId("sign-in-provider-claude"));
    fireEvent.click(claude.getAllByTestId("sign-in-set")[0] as HTMLElement);
    const input = (await screen.findByTestId("sandbox-credential-value")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: `${TOKEN.slice(0, 80)}\n   ${TOKEN.slice(80)}` } });
    expect(input.value).toBe(TOKEN);
    expect(screen.getByTestId("sandbox-credential-paste-note").textContent).toBe(
      "Spaces and line breaks were removed from what you pasted.",
    );
    // A browser pastes a line break into a one-line field as a space.
    fireEvent.change(input, { target: { value: `${TOKEN.slice(0, 60)} ${TOKEN.slice(60)}` } });
    expect(input.value).toBe(TOKEN);
    // Words copied along aren't cut away by a guess: the field says it isn't a token.
    fireEvent.change(input, { target: { value: `Your OAuth token: ${TOKEN}` } });
    const note = screen.getByTestId("sandbox-credential-paste-note").textContent ?? "";
    expect(note).toContain("This doesn't look like one: it starts with sk-ant-oat");
    expect(note).not.toContain(TOKEN.slice(13));
  });

  it("removes spaces inside another provider's key", async () => {
    render();
    const codex = within(await screen.findByTestId("sign-in-provider-codex"));
    fireEvent.click(codex.getByTestId("sign-in-set"));
    const input = (await screen.findByTestId("sandbox-credential-value")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "fake-openai\r\n-key-123" } });
    expect(input.value).toBe("fake-openai-key-123");
  });
});

describe("reading a terminal's output", () => {
  it("reads once the output goes quiet, once, and stops reading when closed", () => {
    vi.useFakeTimers();
    const captures: TokenCapture[] = [];
    const client = tokenCapturingClient(
      { ...createMockClient(), openTerminal: () => channel },
      { prefix: "sk-ant-oat" },
      (c) => captures.push(c),
    );
    const opened = client.openTerminal({ sessionId: null });
    channel.emit("Opening the browser…\r\n");
    vi.advanceTimersByTime(CAPTURE_QUIET_MS);
    expect(captures).toEqual([]);
    channel.emit(screenWith(TOKEN, 50));
    vi.advanceTimersByTime(CAPTURE_QUIET_MS - 1);
    expect(captures).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(captures).toEqual([{ kind: "found", value: TOKEN }]);
    // After a token is read, more output isn't.
    channel.emit(screenWith(TOKEN, 50));
    vi.advanceTimersByTime(CAPTURE_QUIET_MS);
    expect(captures).toHaveLength(1);
    opened.kill();
    expect(channel.killed).toBe(true);
  });

  it("waits through a pause in the middle of a token", () => {
    vi.useFakeTimers();
    const captures: TokenCapture[] = [];
    const client = tokenCapturingClient(
      { ...createMockClient(), openTerminal: () => channel },
      { prefix: "sk-ant-oat" },
      (c) => captures.push(c),
    );
    client.openTerminal({ sessionId: null });
    const text = screenWith(TOKEN, 50);
    const cut = text.indexOf(TOKEN.slice(50, 100)) + 20;
    channel.emit(text.slice(0, cut));
    vi.advanceTimersByTime(CAPTURE_QUIET_MS * 5);
    expect(captures).toEqual([]);
    channel.emit(text.slice(cut));
    vi.advanceTimersByTime(CAPTURE_QUIET_MS);
    expect(captures).toEqual([{ kind: "found", value: TOKEN }]);
  });
});
