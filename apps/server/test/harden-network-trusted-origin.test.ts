import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BindHost } from "../src/network/listener";
import {
  auth,
  dir,
  enable,
  errorOf,
  from,
  GOOD,
  json,
  listener,
  local,
  network,
  signIn,
  statusOf,
  useNetworkApp,
} from "./support/network-app";

useNetworkApp();

/**
 * A reverse proxy on this machine (Tailscale Serve): its connections come from 127.0.0.1 but
 * name the trusted origin's host, which must make them remote (§15.1).
 */
describe("trusted origin through a proxy on this machine", () => {
  const ORIGIN = "https://box.tail1234.ts.net:8445";
  const HOST = "box.tail1234.ts.net:8445";
  const proxied = (path: string, init: RequestInit & { host?: string; xff?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.xff) headers.set("x-forwarded-for", init.xff);
    if (!headers.has("origin") && init.method && init.method !== "GET")
      headers.set("origin", ORIGIN);
    return from("127.0.0.1", path, { ...init, headers, host: init.host ?? HOST });
  };
  const proxiedSignIn = (password = GOOD, xff = "100.64.0.7") =>
    proxied("/api/auth/sign-in", {
      ...json({ password }, { "user-agent": "Mozilla/5.0 (iPhone)" }),
      xff,
    });

  beforeEach(async () => {
    network.store.addTrustedOrigin(ORIGIN);
    await enable();
  });

  it("serves the UI shell and sign-in status to a signed-out device", async () => {
    expect((await proxied("/")).status).toBe(200);
    const status = (await (await proxied("/api/auth/status")).json()) as { remote: boolean };
    expect(status.remote).toBe(true);
  });

  it("matches the host case-insensitively and a default port as :443", async () => {
    network.store.addTrustedOrigin("https://plain.tail1234.ts.net");
    expect((await proxied("/api/auth/status", { host: "PLAIN.tail1234.TS.net" })).status).toBe(200);
    expect((await proxied("/api/auth/status", { host: "plain.tail1234.ts.net:443" })).status).toBe(
      200,
    );
    expect((await proxied("/api/auth/status", { host: "BOX.tail1234.ts.net:8445" })).status).toBe(
      200,
    );
  });

  it("sets a Secure cookie from the matched origin, though the request URL is http", async () => {
    const res = await proxiedSignIn();
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/Secure/);
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    // Not Secure when it came by the LAN address.
    expect((await signIn()).headers.get("set-cookie")).not.toMatch(/Secure/);
  });

  it("stops attempts that rotate X-Forwarded-For with one shared limit", async () => {
    for (let i = 0; i < 10; i++) {
      expect((await proxiedSignIn("wrong password, sorry", `100.64.1.${i}`)).status).toBe(401);
    }
    const next = await proxiedSignIn(GOOD, "100.64.9.9");
    expect(next.status).toBe(429);
    expect((await errorOf(next)).error.code).toBe("rate_limited");
    // The limit is for the proxy path only: a direct sign-in is unaffected.
    expect((await signIn(GOOD, "192.168.1.50")).status).toBe(200);
  });

  /**
   * Tailscale Serve picks its backend by TLS SNI and passes on the client's own `Host`, adding
   * `X-Forwarded-Host` (that same Host), `-Proto` and `-For`. A tailnet client can therefore
   * name a loopback host through the proxy; it must still never count as this machine.
   */

  it("shows the forwarded address as proxy-reported in devices and the log", async () => {
    await proxiedSignIn("wrong password, sorry", "100.64.3.3");
    await proxiedSignIn(GOOD, "100.64.3.4");
    const status = await statusOf(await local("/api/network", { headers: auth }));
    expect(status.devices[0]).toMatchObject({ address: "100.64.3.4", addressViaProxy: true });
    const log = readFileSync(join(dir, "remote-access.log"), "utf8");
    expect(log).toContain("failed sign-in from 100.64.3.3 (reported by proxy)");
    // A missing or bogus header is recorded as unknown, never as the proxy's 127.0.0.1.
    await proxiedSignIn("wrong password, sorry", "not-an-ip");
    expect(readFileSync(join(dir, "remote-access.log"), "utf8")).toContain(
      "from unknown (reported by proxy)",
    );
  });

  it("puts wss:// for the trusted host in connect-src", async () => {
    const csp = (await proxied("/csp")).headers.get("content-security-policy") ?? "";
    expect(csp).toContain(`wss://${HOST}`);
  });

  it("is an ordinary loopback host again once the origin is removed", async () => {
    network.store.removeTrustedOrigin(ORIGIN);
    const res = await proxied("/api/snapshot", { headers: auth });
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden host");
  });

  it("reserves the shared limit while a password is being checked", async () => {
    let finish: (ok: boolean) => void = () => {};
    let calls = 0;
    network.store.checkPassword = () => {
      calls++;
      return new Promise<boolean>((resolve) => {
        finish = resolve;
      });
    };
    const first = proxiedSignIn("anything at all", "100.64.5.1");
    await vi.waitFor(() => expect(calls).toBe(1));
    // Other devices behind the proxy, and the same one again, wait: no second check starts.
    for (const xff of ["100.64.5.2", "100.64.5.3", "100.64.5.1"]) {
      const res = await proxiedSignIn(GOOD, xff);
      expect(res.status, xff).toBe(429);
    }
    expect(calls).toBe(1);
    finish(false);
    expect((await first).status).toBe(401);
    // The reservation is released: the next attempt runs.
    const next = proxiedSignIn(GOOD, "100.64.5.2");
    await vi.waitFor(() => expect(calls).toBe(2));
    finish(true);
    expect((await next).status).toBe(200);
  });

  it("releases the reservation when the check throws", async () => {
    network.store.checkPassword = () => Promise.reject(new Error("boom"));
    expect((await proxiedSignIn(GOOD, "100.64.6.1")).status).toBe(500);
    network.store.checkPassword = async () => true;
    expect((await proxiedSignIn(GOOD, "100.64.6.2")).status).toBe(200);
  });
});

describe("network policy changes", () => {
  it("run one at a time, and a failed bind puts the saved policy back", async () => {
    await network.setPassword({ password: GOOD });
    const order: string[] = [];
    let release: () => void = () => {};
    listener.rebind = async (host: BindHost) => {
      order.push(`start ${host}`);
      if (order.length === 1) await new Promise<void>((r) => (release = r));
      listener.host = host;
      order.push(`end ${host}`);
    };
    const wide = network.update({ enabled: true });
    const narrow = network.update({ loopbackOnly: true });
    await vi.waitFor(() => expect(order).toEqual(["start 0.0.0.0"]));
    release();
    await Promise.all([wide, narrow]);
    expect(order).toEqual(["start 0.0.0.0", "end 0.0.0.0", "start 127.0.0.1", "end 127.0.0.1"]);
    expect(network.store.policy).toEqual({ enabled: true, loopbackOnly: true });
    expect(listener.host).toBe("127.0.0.1");

    listener.rebind = async (host: BindHost) => {
      if (host === "0.0.0.0") throw new Error("EADDRINUSE");
      listener.host = host;
    };
    await expect(network.update({ loopbackOnly: false })).rejects.toThrow("EADDRINUSE");
    expect(network.store.policy).toEqual({ enabled: true, loopbackOnly: true });
    expect(network.desiredHost()).toBe(listener.host);
  });
});
