/**
 * Serves this folder on this computer only: `node dev-server.mjs`. Nothing to install.
 * An open page reloads by itself when a file changes and when the server starts again.
 */
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const FIRST_PORT = Number(process.env.PORT) || 4777;
const TYPES = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
};
const RELOAD = `<script>
  let version;
  new EventSource("/changes").onmessage = ({ data }) => {
    if (version && version !== data) location.reload();
    version = data;
  };
</script>`;

let version = Date.now();
const pages = new Set();
const tell = (page) => page.write(`data: ${version}\n\n`);

const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  if (path === "/changes") {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    pages.add(response);
    request.on("close", () => pages.delete(response));
    tell(response);
    return;
  }
  const name = normalize(path === "/" ? "/index.html" : decodeURIComponent(path));
  const type = TYPES[extname(name)];
  const hidden = name.split(sep).some((part) => part.startsWith("."));
  try {
    if (!type || hidden) throw new Error("Not a page of the app");
    let body = await readFile(join(ROOT, name));
    if (type === "text/html") body = `${body}${RELOAD}`;
    response.writeHead(200, {
      "content-type": `${type}; charset=utf-8`,
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  }
});

watch(ROOT, (_event, file) => {
  if (!file || !TYPES[extname(file)]) return;
  version = Date.now();
  for (const page of pages) tell(page);
});

let port = FIRST_PORT;
server.on("error", (error) => {
  // Another copy may be running: take the next free port.
  if (error.code !== "EADDRINUSE" || port >= FIRST_PORT + 20) throw error;
  port += 1;
  server.listen(port, "127.0.0.1");
});
server.on("listening", () => console.log(`Little list is running at http://127.0.0.1:${port}/`));
server.listen(port, "127.0.0.1");
