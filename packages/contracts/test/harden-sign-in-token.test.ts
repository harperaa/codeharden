import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HARDEN_PROVIDER_SIGN_IN,
  hardenSignInSpec,
  readTokenFromText,
  stripTerminalControls,
  tidyPastedSecret,
} from "../src";

/**
 * Reading the token `claude setup-token` prints out of a terminal's output, and tidying a pasted
 * credential with the same parser. The output below is shaped like the CLI's (its lines and
 * colours, the token hard-wrapped at the terminal's width); every token is fake.
 */

const OAUTH = { prefix: "sk-ant-oat" };
/** 108 characters, like a real one, and plainly fake. */
const TOKEN = `sk-ant-oat01-${"FAKE-token-for-tests-only_".repeat(4)}`.slice(0, 108);
const OTHER = `sk-ant-oat01-${"SECOND-fake-token-xyz_".repeat(5)}`.slice(0, 108);

const SGR = (code: number, text: string) => `\u001b[${code}m${text}\u001b[39m`;

/** The token cut into lines of `width`, each coloured on its own as the CLI's layout does. */
function wrapped(token: string, width: number, pad = ""): string {
  const lines: string[] = [];
  for (let i = 0; i < token.length; i += width) lines.push(token.slice(i, i + width));
  return lines.map((line) => `${pad}${SGR(33, line)}`).join("\n");
}

/** What the CLI prints once the sign-in is approved, the token as given. */
function output(tokenText: string, eol = "\n"): string {
  return [
    "",
    `${SGR(32, "✓")} Long-lived authentication token created`,
    "",
    "Your OAuth token (valid for 1 year):",
    "",
    tokenText,
    "",
    "\u001b[2mStore this token securely. You won't be able to see it again.\u001b[22m",
    "",
    "\u001b[2mUse this token by setting: export CLAUDE_CODE_OAUTH_TOKEN=<token>\u001b[22m",
    "",
    "\u001b[2mYou can revoke it later at https://claude.ai/settings/claude-code\u001b[22m",
    "",
  ].join(eol);
}

afterEach(() => vi.restoreAllMocks());

describe("reading the token from the terminal's output", () => {
  it("reads a token on one line", () => {
    expect(readTokenFromText(output(SGR(33, TOKEN)), OAUTH)).toEqual({
      kind: "found",
      value: TOKEN,
      settled: true,
    });
  });

  it("joins a token wrapped over two lines and over three", () => {
    expect(readTokenFromText(output(wrapped(TOKEN, 80)), OAUTH)).toEqual({
      kind: "found",
      value: TOKEN,
      settled: true,
    });
    expect(readTokenFromText(output(wrapped(TOKEN, 40)), OAUTH)).toEqual({
      kind: "found",
      value: TOKEN,
      settled: true,
    });
  });

  it("reads it through CRLF and lone carriage returns", () => {
    expect(readTokenFromText(output(wrapped(TOKEN, 60), "\r\n"), OAUTH)).toMatchObject({
      value: TOKEN,
    });
    expect(readTokenFromText(output(wrapped(TOKEN, 60), "\r"), OAUTH)).toMatchObject({
      value: TOKEN,
    });
    // A terminal's line discipline turns a program's CRLF into CR CR LF.
    expect(readTokenFromText(output(wrapped(TOKEN, 50), "\r\r\n"), OAUTH)).toMatchObject({
      value: TOKEN,
    });
  });

  it("reads it with indentation and box-drawing characters around each line", () => {
    const boxed = TOKEN.match(/.{1,50}/g)
      ?.map((line) => `  │ ${SGR(33, line)}   │`)
      .join("\n");
    expect(readTokenFromText(output(boxed ?? ""), OAUTH)).toMatchObject({ value: TOKEN });
    expect(readTokenFromText(output(wrapped(TOKEN, 70, "    ")), OAUTH)).toMatchObject({
      value: TOKEN,
    });
  });

  it("reads it through screen redraws, links and cursor moves", () => {
    const redraw = "\u001b[2K\u001b[1A\u001b[2K\u001b[G";
    const link = "\u001b]8;;https://claude.ai\u0007claude.ai\u001b]8;;\u0007";
    const text = `Opening ${link}…${redraw}${output(wrapped(TOKEN, 90))}\u001b[?25h`;
    expect(readTokenFromText(text, OAUTH)).toMatchObject({ value: TOKEN });
  });

  it("joins a prefix broken over the line end", () => {
    const text = output(`${SGR(33, TOKEN.slice(0, 7))}\n${SGR(33, TOKEN.slice(7))}`);
    expect(readTokenFromText(text, OAUTH)).toMatchObject({ value: TOKEN });
  });

  it("takes the last of two tokens printed", () => {
    const text = `${output(wrapped(TOKEN, 80))}$ claude setup-token\n${output(wrapped(OTHER, 80))}`;
    expect(readTokenFromText(text, OAUTH)).toEqual({ kind: "found", value: OTHER, settled: true });
  });

  it("refuses a truncated token instead of guessing, even after a whole one", () => {
    const invalid = { kind: "invalid", reason: "length", settled: true };
    expect(readTokenFromText(output(SGR(33, TOKEN.slice(0, 20))), OAUTH)).toEqual(invalid);
    const text = `${output(SGR(33, TOKEN))}\n${output(SGR(33, OTHER.slice(0, 25)))}`;
    expect(readTokenFromText(text, OAUTH)).toEqual(invalid);
  });

  it("refuses lines joined into something far too long", () => {
    const lines = Array.from({ length: 8 }, () => "A".repeat(80)).join("\n");
    expect(readTokenFromText(`${TOKEN.slice(0, 80)}\n${lines}\nDone.`, OAUTH)).toEqual({
      kind: "invalid",
      reason: "length",
      settled: true,
    });
  });

  it("says a token isn't settled while more of it may still come", () => {
    const head = `Your OAuth token (valid for 1 year):\r\n\r\n${SGR(33, TOKEN.slice(0, 60))}`;
    // Output paused in the middle of the token, at a wrap, or right after its last line.
    expect(readTokenFromText(head, OAUTH)).toMatchObject({ settled: false });
    expect(readTokenFromText(`${head}\r\n`, OAUTH)).toMatchObject({ settled: false });
    expect(readTokenFromText(`${head}\r\n${TOKEN.slice(60, 90)}`, OAUTH)).toMatchObject({
      settled: false,
    });
    // A whole line after it, blank or not, ends it; so does an unfinished line of other text.
    expect(readTokenFromText(`${head}\r\n${TOKEN.slice(60)}\r\n\r\n`, OAUTH)).toEqual({
      kind: "found",
      value: TOKEN,
      settled: true,
    });
    expect(readTokenFromText(`${head}\r\n${TOKEN.slice(60)}\r\nStore th`, OAUTH)).toMatchObject({
      value: TOKEN,
      settled: true,
    });
    expect(readTokenFromText(`${TOKEN} and more`, OAUTH)).toMatchObject({ settled: true });
  });

  it("finds nothing where no token was printed", () => {
    expect(readTokenFromText("", OAUTH)).toEqual({ kind: "none" });
    expect(readTokenFromText("$ claude setup-token\r\nOpening the browser…\r\n", OAUTH)).toEqual({
      kind: "none",
    });
    expect(readTokenFromText(output(SGR(33, TOKEN)), {})).toEqual({ kind: "none" });
  });

  it("doesn't count text that merely contains the prefix", () => {
    const text = `Tokens look like sk-ant-oat01-… and xsk-ant-oat01-${"A".repeat(90)} isn't one\n`;
    expect(readTokenFromText(text, OAUTH)).toEqual({
      kind: "invalid",
      reason: "length",
      settled: true,
    });
    expect(readTokenFromText(`notsk-ant-oat01-${"A".repeat(90)}`, OAUTH)).toEqual({
      kind: "none",
    });
  });

  it("doesn't join the words after a token that ends at its line's end", () => {
    const text = `${SGR(33, TOKEN)}\nStore this token securely.\n`;
    expect(readTokenFromText(text, OAUTH)).toEqual({ kind: "found", value: TOKEN, settled: true });
  });

  it("logs, throws and returns nothing of the token when it can't read one", () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    const results = [
      readTokenFromText(output(SGR(33, TOKEN.slice(0, 30))), OAUTH),
      readTokenFromText(`${TOKEN}\n${"B".repeat(600)}`, OAUTH),
      readTokenFromText("\u001b[", OAUTH),
    ];
    tidyPastedSecret(`${TOKEN.slice(0, 30)}\n`, OAUTH);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    for (const result of results) {
      expect(JSON.stringify(result)).not.toContain(TOKEN.slice(13, 30));
    }
  });
});

describe("stripping a terminal's control sequences", () => {
  it("keeps the text and makes line moves line breaks", () => {
    expect(stripTerminalControls("\u001b[1;33mhi\u001b[0m\r\nthere\u001b[3Cyou\u001b[1Aup")).toBe(
      "hi\nthere you\nup",
    );
    expect(stripTerminalControls("a\u001b(Bb\u001b7c\u0007d\u001bP1$r\u001b\\e")).toBe("abcde");
  });
});

describe("tidying a pasted credential", () => {
  const joined = { value: TOKEN, change: "whitespace", problem: null };

  it("joins a token pasted over two lines, with tabs, CRLF or padding", () => {
    expect(tidyPastedSecret(`${TOKEN.slice(0, 70)}\n  ${TOKEN.slice(70)}\t`, OAUTH)).toEqual(
      joined,
    );
    expect(tidyPastedSecret(`${TOKEN.slice(0, 40)}\r\n${TOKEN.slice(40)}`, OAUTH)).toEqual(joined);
    // A browser's one-line field turns a pasted line break into a space.
    expect(tidyPastedSecret(`${TOKEN.slice(0, 80)} ${TOKEN.slice(80)}`, OAUTH)).toEqual(joined);
    // Some terminals copy the colour codes too.
    expect(tidyPastedSecret(wrapped(TOKEN, 60), OAUTH)).toEqual(joined);
  });

  it("doesn't cut words copied with the token away, and says it isn't one", () => {
    const pasted = `Your OAuth token: ${TOKEN.slice(0, 50)} ${TOKEN.slice(50)} Store this.`;
    expect(tidyPastedSecret(pasted, OAUTH)).toMatchObject({ problem: "prefix" });
    expect(tidyPastedSecret(`${TOKEN} Store this.`, OAUTH)).toMatchObject({
      problem: "characters",
    });
    expect(tidyPastedSecret(TOKEN.slice(0, 30), OAUTH)).toMatchObject({ problem: "length" });
  });

  it("leaves a clean value alone, surrounding spaces included", () => {
    expect(tidyPastedSecret(`  ${TOKEN} `, OAUTH)).toEqual({ ...joined, change: "none" });
    expect(tidyPastedSecret("fake-key-123", {})).toEqual({
      value: "fake-key-123",
      change: "none",
      problem: null,
    });
    expect(tidyPastedSecret("", OAUTH)).toEqual({ value: "", change: "none", problem: null });
  });

  it("removes spaces and line breaks inside a key without a known prefix", () => {
    expect(tidyPastedSecret("fake-open\r\nai-key 123", {})).toEqual({
      value: "fake-openai-key123",
      change: "whitespace",
      problem: null,
    });
  });
});

describe("the sign-in options' shapes", () => {
  it("give every real provider's option a shape, and the token its prefix", () => {
    for (const spec of HARDEN_PROVIDER_SIGN_IN) {
      for (const option of spec.options) {
        if (spec.provider === "fake-keyed") expect(option.shape).toBeUndefined();
        else expect(option.shape).toBeDefined();
      }
    }
    const token = hardenSignInSpec("claude")?.options.find((o) => o.id === "subscription-token");
    expect(token?.shape).toEqual({ prefix: "sk-ant-oat" });
    // Only an option with a command to make one is ever read from a terminal.
    const captured = HARDEN_PROVIDER_SIGN_IN.flatMap((s) => s.options).filter(
      (o) => o.makeCommand && o.shape?.prefix,
    );
    expect(captured.map((o) => o.key)).toEqual(["harden.claude.oauth-token"]);
  });
});
