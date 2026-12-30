import { BUNDLE_NAME, NAME_VERSION } from "../harden/one-pass-patterns";
import { USER_APPS } from "../util/user-apps";
import { type ProcessRow, pathIsInside, programPath } from "./rows";

/** Shells, which do what their command line says and nothing of their own. */
const SHELLS = ["bash", "cmd", "dash", "fish", "ksh", "powershell", "pwsh", "sh", "zsh"];

/**
 * What agents run to build, serve and test a project. A program that isn't listed here is left
 * running when a session stops, so one that is missing is a server too many, never lost work.
 */
const TOOLS = [
  ...["awk", "busybox", "cat", "curl", "cut", "entr", "env", "find", "grep", "head", "less"],
  ...["nohup", "rg", "rsync", "sed", "sleep", "sort", "tail", "tar", "tee", "time", "timeout"],
  ...["watch", "watchexec", "wc", "wget", "xargs"],
  ...["bun", "bunx", "corepack", "deno", "node", "nodemon", "npm", "npx", "pnpm", "ts-node", "tsx"],
  ...["yarn", "esbuild", "tsc", "turbo", "vite", "webpack", "workerd", "wrangler"],
  ...["celery", "flask", "gunicorn", "hypercorn", "jupyter", "pip", "poetry", "py", "pytest"],
  ...["python", "pythonw", "pypy", "uv", "uvicorn", "uvx"],
  ...["bundle", "jekyll", "puma", "rails", "rake", "ruby", "composer", "php", "perl"],
  ...["air", "go", "hugo", "cargo", "cargo-watch", "rustc", "trunk"],
  ...["dotnet", "gradle", "java", "javac", "javaw", "kotlin", "msbuild", "mvn", "sbt", "vstest"],
  ...["dart", "flutter", "swift", "xcodebuild", "elixir", "mix"],
  ...[
    "bazel",
    "cc",
    "clang",
    "clang++",
    "cl",
    "cmake",
    "ctest",
    "g++",
    "gcc",
    "ld",
    "link",
    "make",
  ],
  ...["meson", "ninja", "nmake"],
  ...["chromedriver", "geckodriver", "msedgedriver", "cypress", "playwright"],
  ...["docker", "docker-compose", "ffmpeg", "ffprobe", "gh", "git", "kubectl", "terraform"],
  ...["biome", "clangd", "gopls", "rust-analyzer"],
];

/** Databases and other servers that more than one project, or a person, may rely on. */
const SERVICES = [
  ...["beam.smp", "cassandra", "clickhouse", "clickhouse-server", "cockroach", "couchdb", "erl"],
  ...["etcd", "elasticsearch", "influxd", "mariadbd", "meilisearch", "memcached", "minio"],
  ...["mongod", "mongos", "mysqld", "nats-server", "neo4j", "opensearch", "pocketbase"],
  ...["postgres", "postmaster", "qdrant", "redis-server", "sqlservr", "surreal", "typesense"],
  ...["valkey-server", "weaviate"],
  ...["apache2", "caddy", "cloudflared", "envoy", "haproxy", "httpd", "nginx", "ngrok"],
  ...["tailscaled", "traefik", "adb", "containerd", "dockerd", "gpg-agent", "ollama", "podman"],
  ...["qemu", "ssh-agent", "sshd", "vault", "watchman", "wslservice"],
];

const shells = new Set(SHELLS);
const tools = new Set([...SHELLS, ...TOOLS]);
const services = new Set(SERVICES);

/** A program's file name in lower case, without `.exe` and the version it may end in. */
export function programName(row: ProcessRow): string {
  const path = (programPath(row) ?? "").replace(/ \(deleted\)$/, "");
  // On macOS only the bundle of an app may be known.
  const bundle = BUNDLE_NAME.exec(path)?.[1];
  const file = bundle ?? path.split(/[\\/]/).pop() ?? "";
  return file.toLowerCase().replace(/\.(exe|app)$/, "");
}

/** `python3.12` is `python`. */
const plain = (name: string) => name.replace(NAME_VERSION, "");
const isIn = (names: ReadonlySet<string>, row: ProcessRow) => {
  const name = programName(row);
  return names.has(name) || names.has(plain(name));
};

export const isShell = (row: ProcessRow): boolean => isIn(shells, row);
/** Also what `go run` has built, which runs from the folder for temporary files. */
export const isTool = (row: ProcessRow): boolean =>
  isIn(tools, row) || /[\\/]go-build\d*[\\/]/.test(programPath(row) ?? "");
export const isService = (row: ProcessRow): boolean => isIn(services, row);

/** Whether it was told to do its work without a window, as browsers are by tests. */
export function isHeadless(row: ProcessRow): boolean {
  if (/headless/.test(programName(row))) return true;
  return /(^|[\s"'])--?(headless|batchmode)(?=[=\s"']|$)/i.test(row.commandLine ?? "");
}

/** Whether `row` is an app a person uses (see `USER_APPS`), outside the worktree `dir`. */
export function isUserApp(row: ProcessRow, dir: string, windows: boolean): boolean {
  const path = programPath(row);
  if (!path || pathIsInside(dir, path, windows) || isHeadless(row)) return false;
  // A macOS app bundle (`Foo.app/Contents/MacOS/Foo`), such as an editor built on Electron. Python
  // comes in one too.
  const isBundle = /\.app\/Contents\/MacOS\//.test(path) && !/\/Python\.app\//.test(path);
  return isBundle || USER_APPS.has(programName(row));
}

/**
 * Folders that hold tools rather than projects: a script run from one says nothing about where
 * its work is (`node <...>/node_modules/npm/bin/npm-cli.js run dev`).
 */
const TOOL_FOLDERS = [
  /[\\/](node_modules|(site|dist)-packages|nodejs|dotnet|Python[^\\/]*[\\/]Scripts)([\\/]|$)/i,
  /[\\/]\.(npm|nvm|fnm|volta|pnpm|yarn|bun|deno|cargo|rustup|pyenv)([\\/]|$)/i,
  /[\\/]AppData[\\/](Local|Roaming)[\\/](npm|nvm|fnm|volta|pnpm|yarn|uv|Temp)([\\/]|$)/i,
  /^\/(private\/)?tmp\//,
];

/** What follows is code, whose text says little about where it works (`node -e "..."`). */
const INLINE_CODE = /\s(-e|-c|-p|--eval|--print)\s/;

/** Whether its command line names a file or folder somewhere else than in `dir`. */
export function namesElsewhere(row: ProcessRow, dir: string, windows: boolean): boolean {
  const [line = ""] = (row.commandLine ?? "").split(INLINE_CODE);
  const words = [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)];
  return words
    .slice(1)
    .map((m) => (m[1] ?? m[2] ?? m[3] ?? "").replace(/^--?[\w-]+=["']?/, ""))
    .filter((word) => (windows ? /^([a-z]:[\\/]|\\\\[\w.-]+\\)/i : /^\/./).test(word))
    .some(
      (path) =>
        !pathIsInside(dir, path, windows) && !TOOL_FOLDERS.some((folder) => folder.test(path)),
    );
}
