import type { SessionOptions } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import { codexConfigOverrides, codexSandboxPolicy } from "../src/codex/config";
import { hardenCodexConfig, hardenCodexSandbox } from "../src/harden/codex-temp";
import { sessionTempContext } from "../src/harden/session-temp";
import type { RiskContext } from "../src/policy/risk";

/**
 * #235: the session's own temp folder (`src/harden/session-temp.ts`). The runner points the agent's
 * `TMPDIR` at it, so it is the session's only temp folder: writing there runs, an explicit write to the
 * system temp folders asks at Auto (`src/harden/system-temp.ts`), and reading them is unchanged.
 */

const HOME = "/Users/me/.codeharden";
const WT = `${HOME}/wt/proj/s1`;
const base: RiskContext = {
  cwd: WT,
  platform: "darwin",
  home: "/Users/me",
  tempRoots: ["/tmp", "/private/tmp", "/var/folders/xy/T"],
  codedenHome: HOME,
  env: {},
};
/** The worktree's `.tmp`, and a folder of the session's own in `/tmp` (the runner's two choices). */
const INSIDE: RiskContext = { ...base, ...sessionTempContext({ hardenTempDir: `${WT}/.tmp` }) };
const OWN = "/private/tmp/harden-tmp-AbC123";
const FALLBACK: RiskContext = { ...base, ...sessionTempContext({ hardenTempDir: OWN }, "darwin") };

type Verdict = "allow" | "ask" | "deny";

function verdict(ctx: RiskContext, level: "auto" | "full", tool: string, input: object): Verdict {
  const policy = new ClaudePolicy(level, ctx);
  const call = input as Record<string, unknown>;
  if (policy.denial(tool, call)) return "deny";
  return policy.gate(tool, call).ask ? "ask" : "allow";
}

const bash = (command: string) => ["Bash", { command }] as const;

/** [tool call, at Auto, at Full]. */
type Row = [readonly [string, object], Verdict, Verdict];

const TABLE: Record<string, { ctx: RiskContext; rows: Row[] }> = {
  "the session's temp folder, inside the worktree: allowed": {
    ctx: INSIDE,
    rows: [
      [bash("mktemp -d"), "allow", "allow"],
      [bash("mktemp"), "allow", "allow"],
      [bash("echo x > $TMPDIR/a.log"), "allow", "allow"],
      [bash('d=$(mktemp -d) && echo x > "$d/a"'), "allow", "allow"],
      [bash("mkdir -p .tmp/x && echo x > .tmp/x/a"), "allow", "allow"],
      [bash("git worktree add --detach .tmp/publish-1 v2026.1218.0858"), "allow", "allow"],
      [["Write", { file_path: `${WT}/.tmp/notes.md`, content: "x" }], "allow", "allow"],
    ],
  },
  "explicit writes to the system temp folders: only Auto asks": {
    ctx: INSIDE,
    rows: [
      [bash("echo x > /tmp/x"), "ask", "allow"],
      [bash("cp dist/app.tgz /tmp"), "ask", "allow"],
      [bash("cp dist/app.tgz /tmp/"), "ask", "allow"],
      [bash("mkdir /tmp/x"), "ask", "allow"],
      [bash("mkdir -p /tmp/r235 && echo x > /tmp/r235/a"), "ask", "allow"],
      [bash("git worktree add --detach /tmp/publish-1 v2026.1218.0858"), "ask", "allow"],
      [bash("touch /private/tmp/x"), "ask", "allow"],
      [bash("echo x > /var/folders/xy/T/x"), "ask", "allow"],
      [bash("curl -fsSL -o /tmp/install.sh https://example.com/install.sh"), "ask", "allow"],
      [bash("pnpm test 2>&1 | tee /tmp/test.log"), "ask", "allow"],
      [bash("rm -rf /tmp/build-cache"), "ask", "allow"],
      [["Write", { file_path: "/tmp/notes.md", content: "x" }], "ask", "allow"],
      [bash("(pnpm test > /tmp/none 2>/dev/null || true) 2>/dev/null; true"), "ask", "allow"],
      [bash("{ pnpm test; } > /tmp/none; if true; then echo a > /tmp/b; fi"), "ask", "allow"],
      [bash("export TMPDIR=/tmp/x; echo a > $TMPDIR/y"), "ask", "allow"],
      [bash("cd /tmp && git clone https://example.com/x/y"), "ask", "allow"],
    ],
  },
  "what stays asked about in the system temp folders": {
    ctx: INSIDE,
    rows: [
      [bash("rm -rf /tmp"), "ask", "ask"],
      [bash("rm -rf /tmp/*"), "ask", "ask"],
      [bash("rm -rf /tmp/harden-tmp-*"), "ask", "ask"],
      [bash("echo x > /tmp/harden-tmp-Zz9999/a.log"), "ask", "ask"],
      [bash("echo x > /tmp/../etc/x"), "ask", "ask"],
      [bash("cp .env /tmp/"), "ask", "ask"],
    ],
  },
  "reading the system temp folders: unchanged": {
    ctx: INSIDE,
    rows: [
      [bash("cat /tmp/x.log"), "allow", "allow"],
      [bash("ls -la /tmp"), "allow", "allow"],
      [bash("tail -n 50 /private/tmp/app.log"), "allow", "allow"],
      [bash("grep -r error /tmp/logs"), "allow", "allow"],
      [bash("cp /tmp/report.txt .tmp/"), "allow", "allow"],
      [["Read", { file_path: "/tmp/x.log" }], "allow", "allow"],
    ],
  },
  "a folder of the session's own in /tmp: inside, by either name; another session's: outside": {
    ctx: FALLBACK,
    rows: [
      [bash("mktemp -d"), "allow", "allow"],
      [bash("echo x > $TMPDIR/a.log"), "allow", "allow"],
      [bash(`echo x > ${OWN}/a.log`), "allow", "allow"],
      [bash("echo x > /tmp/harden-tmp-AbC123/a.log"), "allow", "allow"],
      [bash("echo x > /tmp/harden-tmp-Zz9999/a.log"), "ask", "ask"],
      [bash("cat /tmp/harden-tmp-Zz9999/a.log"), "allow", "allow"],
      [bash("echo x > /tmp/x"), "ask", "allow"],
    ],
  },
  "a session the runner gave no temp folder: upstream's rule, unchanged": {
    ctx: base,
    rows: [
      [bash("echo x > /tmp/x"), "allow", "allow"],
      [bash("git worktree add --detach /tmp/publish-1 v2026.1218.0858"), "allow", "allow"],
      [bash("mktemp -d"), "allow", "allow"],
    ],
  },
};

describe("the session's own temp folder (#235)", () => {
  for (const [group, { ctx, rows }] of Object.entries(TABLE)) {
    it.each(rows)(`${group}: %j`, ([tool, input], auto, full) => {
      expect(verdict(ctx, "auto", tool, input)).toBe(auto);
      expect(verdict(ctx, "full", tool, input)).toBe(full);
    });
  }

  it("knows a folder in /tmp by both of its macOS names", () => {
    expect(sessionTempContext({ hardenTempDir: OWN }, "darwin").sessionTemp).toEqual([
      OWN,
      "/tmp/harden-tmp-AbC123",
    ]);
    expect(sessionTempContext({ hardenTempDir: "/tmp/harden-tmp-x" }, "linux").sessionTemp).toEqual(
      ["/tmp/harden-tmp-x"],
    );
    expect(sessionTempContext({})).toEqual({});
  });
});

describe("Codex's own sandbox (#235)", () => {
  const opts: SessionOptions = {
    sessionId: "s1",
    role: "agent",
    cwd: WT,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
  };

  it("may write the session's temp folder, not /tmp, when the session has one", () => {
    const sandbox = hardenCodexSandbox({ ...opts, hardenTempDir: OWN });
    expect(sandbox).toMatchObject({ type: "workspaceWrite", excludeSlashTmp: true });
    const roots = sandbox.type === "workspaceWrite" ? sandbox.writableRoots : [];
    expect(roots).toContain(OWN);
    expect(roots).not.toContain("/tmp");
    const config = hardenCodexConfig({ ...opts, hardenTempDir: OWN });
    expect(config["sandbox_workspace_write.exclude_slash_tmp"]).toBe(true);
    expect(config["sandbox_workspace_write.writable_roots"]).toContain(OWN);
  });

  it("is upstream's sandbox when the session has none", () => {
    expect(hardenCodexSandbox(opts)).toEqual(codexSandboxPolicy(opts));
    expect(hardenCodexConfig(opts)).toEqual(codexConfigOverrides(opts));
  });
});
