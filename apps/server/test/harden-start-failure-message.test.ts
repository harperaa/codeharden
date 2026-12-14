import { describe, expect, it } from "vitest";
import { BackendError } from "../src/execution/backend";
import {
  atStep,
  redactionValues,
  runnerStartMessage,
  START_OUTPUT_LINES,
} from "../src/harden/sandboxes/start-failure";
import { runFailedText, SIGN_IN_REFUSED } from "../src/harden/sign-in-refused";
import { ServiceError } from "../src/services/errors";

/** What a sandbox start that failed says, and that it never shows a secret (start-failure.ts). */

const PASTED = "sk-ant-oat01-FAKEfirstHALF0123456789\nFAKEsecondHALF9876543210abcdef";

describe("the runner start failure message", () => {
  it("names the step, the link's last error and the runner's last lines", () => {
    const message = runnerStartMessage({
      name: "ch-326398fa-135c08",
      seconds: 120,
      during: "starting the session",
      lastLinkError: "runner-link exited 3 (codeden runner-link: no runner is running in /h)",
      output: { lines: ["[t] failed to start: EACCES: permission denied, mkdir '/h/runner'"] },
      known: [],
    });
    expect(message).toBe(
      "The runner in ch-326398fa-135c08 did not answer within 120 s (starting the session, waiting for the runner's handshake over the link). " +
        "Last link attempt: runner-link exited 3 (codeden runner-link: no runner is running in /h). " +
        "The runner's own output (last lines): [t] failed to start: EACCES: permission denied, mkdir '/h/runner'",
    );
  });

  it("says when nothing was printed, nothing failed on the link, or the output can't be read", () => {
    const base = { name: "ch-x", seconds: 120, during: "waking the sandbox", known: [] };
    expect(runnerStartMessage({ ...base, lastLinkError: null, output: { lines: [] } })).toMatch(
      /No link attempt reported an error\. The runner printed nothing\.$/,
    );
    expect(
      runnerStartMessage({ ...base, lastLinkError: null, output: { unreadable: "gone" } }),
    ).toMatch(/The runner's own output couldn't be read: gone\.$/);
  });

  it("masks a stored value and each piece of one pasted over two lines, wherever it shows", () => {
    expect(redactionValues([PASTED])).toEqual(
      expect.arrayContaining([
        PASTED,
        "sk-ant-oat01-FAKEfirstHALF0123456789",
        "FAKEsecondHALF9876543210abcdef",
      ]),
    );
    const message = runnerStartMessage({
      name: "ch-x",
      seconds: 120,
      during: "starting the session",
      lastLinkError: `vercel link: couldn't start: bad ${PASTED.split("\n")[0]}`,
      output: { lines: [`env: ${PASTED.split("\n")[1]}`] },
      known: [PASTED],
    });
    expect(message).not.toContain("FAKEfirstHALF");
    expect(message).not.toContain("FAKEsecondHALF");
  });

  it("keeps a bounded tail of a noisy runner", () => {
    expect(START_OUTPUT_LINES).toBeLessThanOrEqual(20);
    const lines = Array.from(
      { length: START_OUTPUT_LINES },
      (_, i) => `line ${i} ${"x".repeat(290)}`,
    );
    const message = runnerStartMessage({
      name: "ch-x",
      seconds: 120,
      during: "starting the session",
      lastLinkError: null,
      output: { lines },
      known: [],
    });
    expect(message.length).toBeLessThan(3_500);
    expect(message).toContain(`line ${START_OUTPUT_LINES - 1}`);
  });
});

describe("a run that failed because the provider refused the sign-in", () => {
  it("says so on its card; other failures keep the provider's words", () => {
    expect(runFailedText({ kind: "auth", message: "Invalid bearer token" }, "x")).toBe(
      `${SIGN_IN_REFUSED}: Invalid bearer token`,
    );
    expect(runFailedText({ kind: "auth", message: `${SIGN_IN_REFUSED}: y` }, "x")).toBe(
      `${SIGN_IN_REFUSED}: y`,
    );
    expect(runFailedText({ kind: "transient", message: "Slow down" }, "x")).toBe("Slow down");
    expect(runFailedText(undefined, "The agent process crashed")).toBe("The agent process crashed");
  });
});

describe("a start failure's step", () => {
  it("is named for a backend's error, kept for a refusal and for a handshake timeout", () => {
    const named = atStep(new BackendError("The sandbox ch-x didn't start running"), "making it");
    expect(named).toBeInstanceOf(BackendError);
    expect((named as Error).message).toBe(
      "Starting the session's sandbox failed while making it: The sandbox ch-x didn't start running",
    );
    const refusal = new ServiceError(409, "spending_cap", "At the cap");
    expect(atStep(refusal, "making it")).toBe(refusal);
    const late = new BackendError("The runner in ch-x did not answer within 120 s (…)");
    expect(atStep(late, "linking")).toBe(late);
  });
});
