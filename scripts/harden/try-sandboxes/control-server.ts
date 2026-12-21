/**
 * The trial's control endpoint: loopback only, its own random token (printed, and kept in
 * `<trial>/control.json`, 0600, while the trial runs), refusing browsers (any `Origin`) and any
 * `Host` but its own address. `control.mjs` calls it. Never part of the product.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ControlError, type TrialControls } from "./trial-controls";

const MAX_BODY = 4 * 1024;

export interface ControlEndpoint {
  url: string;
  token: string;
  close(): Promise<void>;
}

function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      text += chunk;
      if (text.length > MAX_BODY) {
        reject(new ControlError(413, "body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch {
        reject(new ControlError(400, "the body isn't JSON"));
      }
    });
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(`${JSON.stringify(value, null, 2)}\n`);
}

function sameToken(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function startControl(controls: TrialControls): Promise<ControlEndpoint> {
  const token = randomBytes(24).toString("base64url");
  let host = "";
  const server = createServer((req, res) => {
    void (async () => {
      if (req.headers.origin !== undefined || req.headers.host !== host) {
        return send(res, 403, { error: "the control endpoint is for control.mjs only" });
      }
      const auth = req.headers.authorization ?? "";
      if (!sameToken(auth.replace(/^Bearer\s+/i, ""), token)) {
        return send(res, 401, { error: "wrong token" });
      }
      const path = new URL(req.url ?? "/", `http://${host}`).pathname;
      try {
        if (req.method === "GET" && path === "/status")
          return send(res, 200, await controls.status());
        if (req.method === "POST" && path === "/skip") {
          const { minutes } = await body(req);
          return send(res, 200, await controls.skip(Number(minutes)));
        }
        if (req.method === "POST" && path === "/hold") {
          const { sessionId } = await body(req);
          if (typeof sessionId !== "string" || !sessionId) {
            throw new ControlError(400, "give a session id");
          }
          return send(res, 200, await controls.hold(sessionId));
        }
        return send(res, 404, { error: "commands: GET /status, POST /skip, POST /hold" });
      } catch (error) {
        const status = error instanceof ControlError ? error.status : 500;
        return send(res, status, { error: error instanceof Error ? error.message : String(error) });
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  host = `127.0.0.1:${port}`;
  return {
    url: `http://${host}`,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
