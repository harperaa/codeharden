import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

/**
 * Prod preview's dialog and start hand the request's signal to their checks
 * (`harden/prod-preview/routes.ts`), so a dialog closed before its answer ends its git. That
 * relies on the server's Node adapter aborting the signal when the connection closes before the
 * response is written: checked here over a real socket, with the adapter the server uses.
 */
describe("a request's signal", () => {
  it("is aborted when the client goes away before the answer", async () => {
    let began: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    let aborted = false;
    const app = new Hono().get("/wait", async (c) => {
      began();
      await new Promise<void>((resolve) => {
        c.req.raw.signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve();
          },
          { once: true },
        );
      });
      return c.text("too late");
    });
    const server = createAdaptorServer({ fetch: app.fetch });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const client = new AbortController();
      const request = fetch(`http://127.0.0.1:${port}/wait`, { signal: client.signal }).catch(
        () => undefined,
      );
      await started;
      client.abort();
      await request;
      await vi.waitFor(() => expect(aborted).toBe(true), { timeout: 10_000 });
    } finally {
      server.close();
    }
  });
});
