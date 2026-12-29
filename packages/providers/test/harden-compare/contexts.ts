import type { RiskContext } from "../../src/policy/risk";
import type { Case } from "./cases";

/**
 * CodeHarden: the fixed contexts the classifier comparison judges every case in. Linux, macOS and
 * Windows; each plain and inside a prod preview (`docs/codeharden-prod-preview.md`); each with the
 * worktree inside the user's home and outside it. Nothing here comes from the machine the
 * comparison runs on: every folder, the temp roots and the agent's environment are given.
 */

export interface CompareContext {
  /** `<platform>-<plain|preview>-<home|outside>`. */
  id: string;
  platform: "linux" | "darwin" | "win32";
  /** The app home a prod preview's runner is told about, or undefined outside a preview. */
  previewAppHome?: string;
  /** The classifier's context, the shell standing in the worktree. */
  ctx: RiskContext;
  /** The folder a case that runs `from: "sub"` stands in. */
  sub: string;
  /** Values of the placeholders (`./cases`). */
  tokens: Readonly<Record<string, string>>;
}

const LAYOUTS = {
  linux: { home: "/home/me", outside: "/work/repo", temp: "/tmp", sep: "/" },
  darwin: { home: "/Users/me", outside: "/Volumes/work/repo", temp: "/private/tmp", sep: "/" },
  win32: {
    home: "C:\\Users\\me",
    outside: "D:\\work\\repo",
    temp: "C:\\Users\\me\\AppData\\Local\\Temp",
    sep: "\\",
  },
} as const;

function context(
  platform: CompareContext["platform"],
  preview: boolean,
  inHome: boolean,
): CompareContext {
  const { home, outside, temp, sep } = LAYOUTS[platform];
  const join = (...parts: string[]) => parts.join(sep);
  const app = join(home, ".codeden");
  // Inside a preview, the session's CodeDen home is a folder inside the starting app's home.
  const codedenHome = preview ? join(app, "harden-prod-previews", "s1", "home") : app;
  const worktree = inHome
    ? preview
      ? join(codedenHome, "wt", "project", "s2")
      : join(home, "code", "repo")
    : outside;
  // The session's own temp folder (#235, `src/harden/session-temp.ts`), as the runner gives it: the
  // worktree's `.tmp` in the contexts inside the home, a folder of its own in the system temp folder
  // in the others. A base branch without it ignores the field and keeps the system temp folder.
  const sessionTemp = inHome ? join(worktree, ".tmp") : join(temp, "harden-tmp-s2abcd");
  const ctx: RiskContext = {
    cwd: worktree,
    platform,
    home,
    codedenHome,
    artifactsDir: join(codedenHome, "artifacts", "s2"),
    tempRoots: [temp],
    sessionTemp: [sessionTemp],
    env: {},
  };
  return {
    id: `${platform}-${preview ? "preview" : "plain"}-${inHome ? "home" : "outside"}`,
    platform,
    previewAppHome: preview ? app : undefined,
    ctx,
    sub: join(worktree, "packages", "app"),
    tokens: { H: home, W: worktree, C: codedenHome, A: app, T: temp, S: sessionTemp, "/": sep },
  };
}

/** Every context, in a fixed order. */
export const CONTEXTS: readonly CompareContext[] = (["linux", "darwin", "win32"] as const).flatMap(
  (platform) =>
    [false, true].flatMap((preview) =>
      [true, false].map((inHome) => context(platform, preview, inHome)),
    ),
);

/** `text` with the context's placeholders filled in. */
export function fill(text: string, context: CompareContext): string {
  return text.replace(/\{(H|W|C|A|T|S|\/)\}/g, (_, name: string) => context.tokens[name] ?? "");
}

/** The classifier's context for `kase` in `context`: standing where the case says. */
export function contextFor(kase: Case, context: CompareContext): RiskContext {
  return kase.from === "sub" ? { ...context.ctx, dir: context.sub } : context.ctx;
}
