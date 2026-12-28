import { createHash } from "node:crypto";
import { type CloudDriverEnv, NO_DRIVER_ENV } from "../../driver";
import { VERCEL_CREDENTIALS } from "./account";
import { deadline } from "./deadline";
import {
  httpStatusOf,
  type VercelClient,
  type VercelClientFactory,
  type VercelCredential,
  type VercelSandbox,
} from "./port";

/** The most rule values kept for scrubbing (a policy holds a handful). */
const MAX_RULE_SECRETS = 256;

/**
 * The Vercel driver's way to the API (phase C7, split out in C8): the credential read from the
 * keychain for each use, the client made with it, a deadline on every call, retries on 429, and
 * every message scrubbed of the token and of every value a policy rule set (C8's injected
 * token and keys).
 */
export class VercelApi {
  protected readonly env: CloudDriverEnv;
  /** The last credential read, to scrub its values from messages. */
  private secrets: string[] = [];
  /** Values the driver put in policy rules, newest last. */
  private readonly ruleSecrets: string[] = [];
  private cached: { key: string; client: Promise<VercelClient> } | null = null;

  constructor(
    protected readonly api: {
      env?: CloudDriverEnv;
      log?: (message: string) => void;
      clients: VercelClientFactory;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {
    this.env = api.env ?? NO_DRIVER_ENV;
  }

  protected log(message: string): void {
    this.api.log?.(this.scrub(message));
  }

  protected sleep(ms: number): Promise<void> {
    return (this.api.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t))))(ms);
  }

  /** Any value of the credential or of a rule, taken out of a message. */
  scrub(text: string): string {
    let out = text;
    for (const secret of [...this.secrets, ...this.ruleSecrets]) {
      if (secret) out = out.split(secret).join("***");
    }
    return out;
  }

  /** Remember values a policy rule carries, so no message shows them. */
  protected holdSecrets(values: string[]): void {
    for (const value of values) {
      if (!value || this.ruleSecrets.includes(value)) continue;
      this.ruleSecrets.push(value);
      if (this.ruleSecrets.length > MAX_RULE_SECRETS) this.ruleSecrets.shift();
    }
  }

  protected fail(error: unknown): never {
    const status = httpStatusOf(error);
    const message = this.scrub(error instanceof Error ? error.message : String(error));
    throw Object.assign(new Error(`Vercel: ${message}`), status === null ? {} : { status });
  }

  protected async credential(): Promise<VercelCredential | null> {
    const [token, teamId, projectId] = await Promise.all(
      VERCEL_CREDENTIALS.map((field) => this.env.secret(field.key)),
    );
    if (!token || !teamId || !projectId) return null;
    this.secrets = [token];
    return { token, teamId, projectId };
  }

  protected async client(): Promise<VercelClient> {
    const credential = await this.credential();
    if (!credential)
      throw new Error("Vercel Sandbox isn't set up: its access token, team and project are needed");
    const key = createHash("sha256")
      .update(`${credential.token}\0${credential.teamId}\0${credential.projectId}`)
      .digest("hex");
    if (this.cached?.key !== key) this.cached = { key, client: this.api.clients(credential) };
    return this.cached.client;
  }

  /**
   * Run `fn` against the API within its deadline, waiting and trying again on 429 (the control
   * plane's rate limit). Every call the driver makes goes through here or `within`.
   */
  protected async call<T>(fn: (client: VercelClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await deadline(
          this.client().then((client) => fn(client)),
          "Vercel's API",
        );
      } catch (error) {
        if (httpStatusOf(error) === 429 && attempt < 4) {
          await this.sleep(1000 * 2 ** attempt);
          continue;
        }
        this.fail(error);
      }
    }
  }

  /** A call on a sandbox or command handle, within its deadline; its error scrubbed. */
  protected within<T>(promise: Promise<T>, what: string): Promise<T> {
    return deadline(promise, what).catch((error: unknown) => this.fail(error));
  }

  protected box(name: string): Promise<VercelSandbox | null> {
    return this.call((c) => c.get(name));
  }

  /** The sandbox, running: refused when it isn't, so nothing here resumes it by itself. */
  protected async running(name: string): Promise<VercelSandbox> {
    const box = await this.box(name);
    if (!box) throw new Error(`No Vercel sandbox named ${name}`);
    if (box.status !== "running")
      throw new Error(`The sandbox ${name} isn't running (${box.status})`);
    return box;
  }
}
