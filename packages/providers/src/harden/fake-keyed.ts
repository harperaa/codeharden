import { createHash } from "node:crypto";
import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import {
  type ForkConversationOptions,
  type ProviderAdapter,
  type ProviderSession,
  withFork,
} from "../adapter";
import { FakeProvider } from "../fake/adapter";
import { FakeSession } from "../fake/session";

/** The variable the keyed Fake reads its key from (`HARDEN_PROVIDER_SIGN_IN`'s `fake-keyed`). */
export const FAKE_KEYED_ENV = "FAKE_KEYED_API_KEY";

/** A short, one-way fingerprint of a key: what the keyed Fake says instead of the key itself. */
export function fakeKeyFingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

/**
 * The scripted provider that needs a sign-in (cloud sandboxes phase C6, development and tests):
 * the Fake, except that it isn't credential-free and each session reads its key from its own
 * environment (`SessionOptions.env`, as every real provider does), never from the process's.
 * Without one a session doesn't open; with one, each reply ends with the key's fingerprint, so a
 * test can tell which key reached it without the key being printed anywhere.
 */
export class FakeKeyedProvider implements ProviderAdapter {
  readonly id = "fake-keyed";
  readonly displayName = "Fake (keyed)";
  private readonly fake = new FakeProvider();

  async detect(): Promise<ProviderStatus> {
    return { ...(await this.fake.detect()), providerId: this.id, authMethod: "api-key" };
  }

  capabilities(): ProviderCapabilities {
    return { ...this.fake.capabilities(), credentialFree: false };
  }

  models(): ModelInfo[] {
    return this.fake.models();
  }

  async openSession(opts: SessionOptions): Promise<ProviderSession> {
    const key = opts.env?.[FAKE_KEYED_ENV];
    if (!key) throw new Error(`${FAKE_KEYED_ENV} isn't set: this provider needs its key`);
    const print = fakeKeyFingerprint(key);
    return new FakeSession(await withFork(this, opts), {
      delayMs: 15,
      reply: (prompt) => `Echo: ${prompt} [key ${print}]`,
    });
  }

  forkConversation(resumeToken: string, opts?: ForkConversationOptions): Promise<string> {
    return this.fake.forkConversation(resumeToken, opts);
  }
}
