import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { type RiskAssessment, risky } from "../policy/assessment";
import { binName } from "../policy/command-words";
import {
  homeOf,
  isInside,
  isWin,
  type PathContext,
  pathApi,
  resolveAgainst,
} from "../policy/paths";

/**
 * A container given the Docker socket asks at Auto (#235). This module is CodeHarden's;
 * `policy/risk.ts` asks `dockerSocketRisk` in one line.
 *
 * The socket (`/var/run/docker.sock`, Docker Desktop's `~/.docker/run/docker.sock`, Podman's)
 * controls the host's Docker: a container that has it can start another container that mounts any
 * folder of the host, CodeDen's home included. Upstream runs such a command without asking. Here
 * these ask at Auto (Full still runs them, as it runs a global install):
 * - `docker run|create|service create …` with a mount (`-v`, `--volume`, `--mount`) whose source is
 *   a socket, or a folder holding one (`/var/run`, `/run`, the home folder, `/`), or whose target is
 *   a socket;
 * - any word of `docker run|create|exec|compose run …` that names a socket
 *   (`-e DOCKER_HOST=unix:///var/run/docker.sock`);
 * - `docker compose up|run|create` and `docker stack deploy` whose compose file does the same in
 *   `volumes:` or `environment:`. The file is read only inside the worktree, as text (no YAML
 *   loading), at most `MAX_COMPOSE_BYTES`, and never through a link; one outside the worktree (or a
 *   link, or `-f -`) isn't read, so it asks.
 * Plain `docker build`, `docker run -v "$PWD":/app …`, `docker compose up|down|logs|exec` and the
 * rest keep upstream's verdict.
 */

const ENGINES = new Set(["docker", "podman", "nerdctl"]);
const COMPOSE_BINS = new Set(["docker-compose", "podman-compose"]);

/** A socket's name: Docker's and Podman's Unix sockets, and Docker's Windows pipe. */
const SOCKET_NAME = /(?:^|[\\/])(?:docker|podman)\.sock(?:\.raw)?$|[\\/]pipe[\\/]docker_engine$/i;
/** A word that names a socket anywhere in it (`unix:///var/run/docker.sock`). */
const SOCKET_WORD = /(?:docker|podman)\.sock|docker_engine/i;

/** Where the sockets are; a mount of any of these or a folder above them hands one over. */
const SOCKET_PATHS = [
  "/var/run/docker.sock",
  "/run/docker.sock",
  "/private/var/run/docker.sock",
  "/run/podman/podman.sock",
  "~/.docker/run/docker.sock",
  "~/.docker/desktop/docker.sock",
];
/** Rootless Docker and Podman keep theirs under the user's runtime folder. */
const RUNTIME_DIR = /^\/run\/user(?:\/\d+)?(?:\/(?:docker|podman))?\/?$/;

/** Docker's options before the subcommand that take a value. */
const GLOBAL_VALUES = new Set(["-H", "--host", "-c", "--context", "--config", "-l", "--log-level"]);
const GLOBAL_FILES = /^--tls(?:cacert|cert|key)$/;
/** Compose's options before the subcommand that take a value; `-f` and the folder are kept. */
const COMPOSE_VALUES = new Set(["-p", "--project-name", "--env-file", "--profile", "--ansi"]);
const COMPOSE_VALUES_TOO = new Set(["--parallel", "--progress"]);

/** The largest compose file read; a larger one isn't checked, so it asks. */
export const MAX_COMPOSE_BYTES = 256 * 1024;
const DEFAULT_COMPOSE = [
  "compose.yaml",
  "compose.yml",
  "docker-compose.yaml",
  "docker-compose.yml",
];
const OVERRIDES = [
  "compose.override.yaml",
  "compose.override.yml",
  "docker-compose.override.yaml",
  "docker-compose.override.yml",
];

/** A compose file's text, `missing`, or `unreadable` (too large, a link, or an error). */
type Read = string | "missing" | "unreadable";

function readHere(file: string): Read {
  // A path of another system's shape (a context for another platform, in tests) isn't on this disk.
  if (!isAbsolute(file)) return "missing";
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_COMPOSE_BYTES) {
      return "unreadable";
    }
    return readFileSync(file, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
  }
}

let reader: (file: string) => Read = readHere;

/** Reads compose files with `read` until the returned function puts the disk back. For tests. */
export function readComposeWith(read: (file: string) => Read): () => void {
  const before = reader;
  reader = read;
  return () => {
    reader = before;
  };
}

const unquote = (word: string) => word.replace(/["']/g, "");
const SOCKET = "the Docker socket, which controls the host's Docker";
const COMPOSE = `which gives one ${SOCKET}`;

/** True when mounting `source` (as written) hands a container a socket. */
function exposes(source: string, ctx: PathContext): boolean {
  if (SOCKET_NAME.test(source)) return true;
  if (isWin(ctx) || !/^[/~.$]/.test(source)) return false;
  const abs = resolveAgainst(source, ctx);
  if (SOCKET_NAME.test(abs) || RUNTIME_DIR.test(abs)) return true;
  const home = homeOf(ctx);
  return SOCKET_PATHS.some((s) => isInside(s.replace(/^~/, home), abs, ctx));
}

/** The source and target of a `-v` value (`src:dst[:opts]`, `C:\src:dst` on Windows). */
function volumeParts(value: string): [string, string] {
  const drive = /^[a-z]:[\\/]/i.test(value) ? 2 : 0;
  const at = value.indexOf(":", drive);
  if (at < 0) return ["", value];
  const rest = value.slice(at + 1);
  const end = rest.search(/:(?:[a-z,]+)$/i);
  return [value.slice(0, at), end < 0 ? rest : rest.slice(0, end)];
}

/** The source and target of a `--mount` value (`type=bind,source=…,target=…`). */
function mountParts(value: string): [string, string] {
  let source = "";
  let target = "";
  for (const field of value.split(",")) {
    const [key = "", ...v] = field.split("=");
    const val = v.join("=");
    if (/^(?:source|src)$/i.test(key)) source = val;
    if (/^(?:target|dst|destination)$/i.test(key)) target = val;
  }
  return [source, target];
}

/** The mounts a container command's words make: `[source, target]` each. */
function mountsOf(args: readonly string[]): [string, string][] {
  const out: [string, string][] = [];
  for (const [i, word] of args.entries()) {
    const next = args[i + 1] ?? "";
    const volume = /^(?:-v|--volume)$/.exec(word) ? next : /^(?:-v|--volume=)(.+)$/.exec(word)?.[1];
    if (volume !== undefined) out.push(volumeParts(volume));
    const mount = /^--mount(?:-add)?$/.test(word)
      ? next
      : /^--mount(?:-add)?=(.+)$/.exec(word)?.[1];
    if (mount !== undefined) out.push(mountParts(mount));
  }
  return out;
}

/** The verdict on mounts and words of a container command, or undefined. */
function containerRisk(
  args: readonly string[],
  mounts: boolean,
  ctx: PathContext,
): RiskAssessment | undefined {
  if (mounts) {
    for (const [source, target] of mountsOf(args)) {
      if (SOCKET_NAME.test(target) || (source && SOCKET_NAME.test(source))) {
        return risky("other", `Gives a container ${SOCKET}`);
      }
      if (source && exposes(source, ctx)) {
        return risky("other", `Mounts ${source} into a container, which gives it ${SOCKET}`);
      }
    }
  }
  const word = args.find((a) => SOCKET_WORD.test(a));
  return word ? risky("other", `Gives a container ${SOCKET} (${word})`) : undefined;
}

/** What a compose file's text hands a container, or undefined. */
function composeTextRisk(text: string, file: string, ctx: PathContext): RiskAssessment | undefined {
  const there = { ...ctx, dir: pathApi(ctx).dirname(file) };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(?:^|\s)#.*$/, "");
    if (SOCKET_WORD.test(line)) return risky("other", `Starts containers from ${file}, ${COMPOSE}`);
    const short = /^\s*-\s*["']?([^\s"']+)["']?\s*$/.exec(line)?.[1];
    const long = /^\s*source:\s*["']?([^\s"']+)/.exec(line)?.[1];
    const source = long ?? (short?.includes(":") ? volumeParts(short)[0] : undefined);
    if (source && exposes(source, there)) {
      return risky("other", `Starts containers from ${file}, which mounts ${source}: ${COMPOSE}`);
    }
  }
  return undefined;
}

/** The verdict on the compose files a command starts containers from, or undefined. */
function composeRisk(
  files: string[],
  dir: string | undefined,
  ctx: PathContext,
): RiskAssessment | undefined {
  const here = dir ? { ...ctx, dir: resolveAgainst(dir, ctx) } : ctx;
  const p = pathApi(ctx);
  const named = files.length > 0;
  const paths = named
    ? files.map((f) => (f === "-" ? f : resolveAgainst(f, here)))
    : [...DEFAULT_COMPOSE, ...OVERRIDES].map((f) => p.join(here.dir ?? here.cwd, f));
  for (const file of paths) {
    const inside = file !== "-" && isInside(file, ctx.cwd, ctx);
    const read = inside ? reader(file) : "unreadable";
    if (read === "missing") continue;
    if (read === "unreadable") {
      const where = inside ? "" : ", outside the worktree,";
      return risky(
        "other",
        `Starts containers from ${file}${where} which couldn't be checked for ${SOCKET}`,
      );
    }
    const risk = composeTextRisk(read, file, ctx);
    if (risk) return risk;
  }
  return undefined;
}

/** `compose`'s words after the program: its files, its folder, and the subcommand's words. */
function composeCommand(args: readonly string[]) {
  const files: string[] = [];
  let dir: string | undefined;
  let i = 0;
  for (; i < args.length; i++) {
    const word = args[i] ?? "";
    const [name = "", inline] = word.split(/=(.*)/s);
    if (!word.startsWith("-")) break;
    const value = inline ?? args[i + 1] ?? "";
    if (name === "-f" || name === "--file") files.push(value);
    else if (name === "--project-directory") dir = value;
    else if (!COMPOSE_VALUES.has(name) && !COMPOSE_VALUES_TOO.has(name)) continue;
    if (inline === undefined) i++;
  }
  return { files, dir, sub: args[i] ?? "", rest: args.slice(i + 1) };
}

/** The verdict on `docker compose …` (or `docker-compose …`), or undefined. */
function composeVerdict(args: readonly string[], ctx: PathContext): RiskAssessment | undefined {
  const { files, dir, sub, rest } = composeCommand(args);
  if (sub === "exec") return containerRisk(rest, false, ctx);
  if (!["up", "run", "create"].includes(sub)) return undefined;
  return containerRisk(rest, sub === "run", ctx) ?? composeRisk(files, dir, ctx);
}

/** The subcommand after Docker's own options, and the words after it. */
function subcommand(args: readonly string[]): { sub: string; rest: string[] } {
  let i = 0;
  for (; i < args.length; i++) {
    const word = args[i] ?? "";
    if (!word.startsWith("-")) break;
    if (!word.includes("=") && (GLOBAL_VALUES.has(word) || GLOBAL_FILES.test(word))) i++;
  }
  return { sub: args[i] ?? "", rest: args.slice(i + 1) };
}

/**
 * The verdict on a container engine's command (`bin`, its words as written), or undefined for
 * every other command and every engine command that hands no container a socket.
 */
export function dockerSocketRisk(
  bin: string,
  words: readonly string[],
  ctx: PathContext,
): RiskAssessment | undefined {
  const name = binName(bin);
  const args = words.map(unquote);
  if (COMPOSE_BINS.has(name)) return composeVerdict(args, ctx);
  if (!ENGINES.has(name)) return undefined;
  let { sub, rest } = subcommand(args);
  if (sub === "container" || sub === "service" || sub === "stack") {
    const group = sub;
    sub = `${group} ${rest[0] ?? ""}`;
    rest = rest.slice(1);
  }
  switch (sub) {
    case "run":
    case "create":
    case "container run":
    case "container create":
    case "service create":
    case "service update":
      return containerRisk(rest, true, ctx);
    case "exec":
    case "container exec":
      return containerRisk(rest, false, ctx);
    case "compose":
      return composeVerdict(rest, ctx);
    case "stack deploy": {
      const files = rest.flatMap((w, i) =>
        /^(?:-c|--compose-file)$/.test(w)
          ? [rest[i + 1] ?? ""]
          : (/^--compose-file=(.+)$/.exec(w)?.slice(1) ?? []),
      );
      return files.length > 0 ? composeRisk(files, undefined, ctx) : undefined;
    }
    default:
      return undefined;
  }
}
