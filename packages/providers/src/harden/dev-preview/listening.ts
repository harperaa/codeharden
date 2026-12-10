import { connect, createServer } from "node:net";

/** Does something accept connections on this loopback port (IPv4 or IPv6)? */
export async function isListening(port: number, timeoutMs = 400): Promise<boolean> {
  const answers = await Promise.all([
    connects("127.0.0.1", port, timeoutMs),
    connects("::1", port, timeoutMs),
  ]);
  return answers.some(Boolean);
}

function connects(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function binds(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => {
      // No IPv6 on this machine: that address can't be taken by anyone else either.
      resolve(error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT");
    });
    server.listen({ host, port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/**
 * Is this port free on loopback? Nothing answers on it, and it can be bound on both loopback
 * addresses. The connection test comes first: on macOS a specific address can be bound beside
 * a listener on every address, so binding alone would call a taken port free.
 */
export async function portIsFree(port: number): Promise<boolean> {
  if (await isListening(port, 200)) return false;
  return (await binds("127.0.0.1", port)) && (await binds("::1", port));
}
