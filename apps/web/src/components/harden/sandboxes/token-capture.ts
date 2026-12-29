import { type HardenSecretShape, readTokenFromText } from "@codeden/contracts";
import type { CodeDenClient } from "@/lib/api";
import type { TerminalChannel } from "@/lib/api/types";

/**
 * Reading the token `claude setup-token` prints, from the "Make one…" terminal's own output, on
 * the page. The terminal's output already arrives here (the page draws it); nothing new is asked
 * of the server. What is kept for reading is the end of that output, in memory only, and it is
 * dropped as soon as a token is read or the terminal closes. Nothing here logs.
 */

/** The most output kept for reading (its end): the token is on the last screen. */
export const CAPTURE_KEEP_CHARS = 64_000;
/** No output for this long after some: the command is done printing for now. */
export const CAPTURE_QUIET_MS = 700;

/** What the terminal's output gave: a token, or a token-like text that can't be one. */
export type TokenCapture = { kind: "found"; value: string } | { kind: "invalid" };

/** A terminal channel whose output is also read for a token of `shape`. */
function capturing(
  channel: TerminalChannel,
  shape: HardenSecretShape,
  onCapture: (capture: TokenCapture) => void,
): TerminalChannel {
  let output = "";
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Reads what was kept. While the terminal runs, a token counts only once something that can't
   * continue it has followed it (`settled`): output can pause in the middle of a token. Once the
   * shell has exited (`final`), nothing more comes.
   */
  const read = (final: boolean) => {
    timer = undefined;
    if (done) return;
    const found = readTokenFromText(output, shape);
    if (found.kind === "none" || (!found.settled && !final)) return;
    if (found.kind === "invalid") return onCapture({ kind: "invalid" });
    done = true;
    output = "";
    onCapture({ kind: "found", value: found.value });
  };
  const offData = channel.onData((data) => {
    if (done) return;
    output = (output + data).slice(-CAPTURE_KEEP_CHARS);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => read(false), CAPTURE_QUIET_MS);
  });
  const offEvent = channel.onEvent((event) => {
    if (event.type !== "exited") return;
    if (timer) clearTimeout(timer);
    read(true);
  });
  const stop = () => {
    if (timer) clearTimeout(timer);
    done = true;
    output = "";
    offData();
    offEvent();
  };
  return {
    write: (data) => channel.write(data),
    resize: (cols, rows) => channel.resize(cols, rows),
    onData: (listener) => channel.onData(listener),
    onEvent: (listener) => channel.onEvent(listener),
    close: () => {
      stop();
      channel.close();
    },
    kill: () => {
      stop();
      channel.kill();
    },
  };
}

/**
 * The client as it is, except that each terminal it opens is read for a token of `shape`
 * (`onCapture` hears what was found). Given to the terminal of the "Make one…" dialog only.
 */
export function tokenCapturingClient(
  client: CodeDenClient,
  shape: HardenSecretShape,
  onCapture: (capture: TokenCapture) => void,
): CodeDenClient {
  const wrapped: CodeDenClient = Object.create(client);
  wrapped.openTerminal = (opts) => capturing(client.openTerminal(opts), shape, onCapture);
  return wrapped;
}
