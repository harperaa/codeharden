import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RunnerCommand, RunnerRecord } from "@codeden/contracts";
import { fakeKeyFingerprint } from "@codeden/providers";
import { vi } from "vitest";
import { RunnerClient } from "../../src/runner/client";
import type { SandboxesEnv } from "./harden-sandboxes-env";

/**
 * Helpers for the provider sign-in tests (cloud sandboxes phase C6). Every credential here is an
 * obviously fake string, distinctive enough that a grep for it finds every copy.
 */

/** The keyed Fake's test key: never a real credential. */
export const FAKE_KEY = "fake-c6-test-key-0f1e2d3c4b5a-NOT-A-REAL-KEY";
/** Its fingerprint, which the keyed Fake prints instead of the key. */
export const FAKE_KEY_PRINT = fakeKeyFingerprint(FAKE_KEY);

/** Store the keyed Fake's key for sandboxes, from this computer (or `peer`). */
export async function setFakeKey(env: SandboxesEnv, value = FAKE_KEY, peer?: string) {
  return env.call("PUT", "/sign-in/fake-keyed/options/api-key", { value }, peer);
}

/** The session's assistant replies, oldest first. */
export function replies(env: SandboxesEnv, sessionId: string): string[] {
  return env.server.store
    .listAfter(0, 100_000, [sessionId])
    .filter((e) => e.type === "agent.item.completed")
    .map((e) => (e.payload as { item?: { kind?: string; text?: string } }).item)
    .filter((item) => item?.kind === "assistant_message")
    .map((item) => item?.text ?? "");
}

/** One `harden.credentials` the server sent, with the record it went to. */
export interface SentCredentials {
  recordId: string | undefined;
  providers: Record<string, Record<string, string>>;
  /** The order the client sent commands in on that link, up to this one. */
  before: string[];
}

/**
 * Watch every command every runner client sends: the `harden.credentials` ones are kept (in the
 * test's memory only), with what that client sent before them.
 */
export function watchCommands() {
  const sent: SentCredentials[] = [];
  const names = new Map<RunnerClient, string[]>();
  const original = RunnerClient.prototype.request;
  const spy = vi.spyOn(RunnerClient.prototype, "request").mockImplementation(function (
    this: RunnerClient,
    command,
    timeoutMs,
  ) {
    const list = names.get(this) ?? [];
    names.set(this, list);
    const cmd = command as RunnerCommand;
    if (cmd.name === "harden.credentials") {
      const recordId = (this as unknown as { opts: { recordId?: string } }).opts.recordId;
      sent.push({ recordId, providers: cmd.providers, before: [...list] });
    }
    list.push(cmd.name);
    return original.call(this, command, timeoutMs) as never;
  });
  return {
    sent,
    /** The commands each record's clients sent, in order. */
    namesFor(recordId: string): string[] {
      return [...names.entries()]
        .filter(
          ([client]) =>
            (client as unknown as { opts: { recordId?: string } }).opts.recordId === recordId,
        )
        .flatMap(([, list]) => list);
    },
    restore: () => spy.mockRestore(),
  };
}

/** The session's live sandbox record. */
export function recordOf(env: SandboxesEnv, sessionId: string): RunnerRecord | undefined {
  return env.server.runners.list().find((r) => r.sessionId === sessionId && r.state !== "deleted");
}

/** Every file under `dir` (recursively) whose bytes hold `needle`, by path. */
export function filesHolding(dir: string, needle: string): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  const walk = (path: string) => {
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(path);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name));
    } else if (stat.isFile() && stat.size < 64 * 1024 * 1024) {
      if (readFileSync(path).includes(needle)) found.push(path);
    }
  };
  walk(dir);
  return found;
}
