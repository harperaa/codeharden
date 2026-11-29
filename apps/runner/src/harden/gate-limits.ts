import type { Duplex } from "node:stream";

/**
 * How many connections a token gate holds and how long a slow one may take (the final review,
 * minor 13): a client that opens many connections, or sends its headers a byte at a time, is
 * dropped without starving the others. Behind a provider's proxy every connection may come from
 * the proxy's own address, so the per-client cap is generous: it bounds one address, not one
 * person.
 */
export interface GateLimits {
  /** Connections open at once, from everyone. */
  total: number;
  /** Connections open at once from one remote address. */
  perClient: number;
  /** The longest a request's headers may take to arrive. */
  headersTimeoutMs: number;
  /** The longest a whole request may take to arrive. */
  requestTimeoutMs: number;
  /** A connection with nothing sent either way for this long is closed. */
  idleMs: number;
  /** The same for a WebSocket (hot reload), which may stay quiet longer. */
  upgradedIdleMs: number;
  /** How often Node checks the header and request deadlines. */
  checkEveryMs: number;
}

export const DEFAULT_GATE_LIMITS: GateLimits = {
  total: 256,
  perClient: 64,
  headersTimeoutMs: 10_000,
  requestTimeoutMs: 60_000,
  idleMs: 60_000,
  upgradedIdleMs: 30 * 60_000,
  checkEveryMs: 1_000,
};

/** The gate's open connections, counted per remote address; refuses one past either cap. */
export class GateConnections {
  private readonly all = new Set<Duplex>();
  private readonly byClient = new Map<string, number>();
  private clients = 0;

  constructor(private readonly limits: GateLimits) {}

  /** Clients' connections open now. */
  get size(): number {
    return this.clients;
  }

  /** Take a new connection, or destroy it when a cap is reached; true when it was taken. */
  admit(socket: Duplex, client: string | undefined): boolean {
    const key = client ?? "?";
    const mine = this.byClient.get(key) ?? 0;
    if (this.clients >= this.limits.total || mine >= this.limits.perClient) {
      socket.destroy();
      return false;
    }
    this.add(socket);
    this.clients++;
    this.byClient.set(key, mine + 1);
    socket.once("close", () => {
      this.clients--;
      const left = (this.byClient.get(key) ?? 1) - 1;
      if (left > 0) this.byClient.set(key, left);
      else this.byClient.delete(key);
    });
    this.quiet(socket, this.limits.idleMs);
    return true;
  }

  /** Keep a connection the gate made itself (to the preview), so a close ends it too. */
  add(socket: Duplex): void {
    this.all.add(socket);
    socket.once("close", () => this.all.delete(socket));
  }

  /** A connection that became a WebSocket may stay quiet for longer. */
  upgraded(socket: Duplex): void {
    this.quiet(socket, this.limits.upgradedIdleMs);
  }

  /** End every connection (the gate closes). */
  destroyAll(): void {
    for (const socket of this.all) socket.destroy();
    this.all.clear();
  }

  private quiet(socket: Duplex, ms: number): void {
    const timed = socket as Duplex & { setTimeout?: (ms: number, cb: () => void) => void };
    timed.setTimeout?.(ms, () => socket.destroy());
  }
}
