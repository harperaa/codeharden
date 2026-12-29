import type { ProviderId, Role } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { WORKTREE_RULE, withWorktreeRule } from "../src/harden/worktree-rule";
import { type LauncherDeps, SessionLauncher } from "../src/services/sessions/launcher";
import { sampleSession } from "./helpers";

// #235: every session is told to keep its commands inside its own folder, whatever its role,
// project or provider; the approval gate refuses CodeDen's home at every level.

function launcher(systemPrompt: boolean): SessionLauncher {
  const providers = ["claude", "codex", "opencode", "cursor"].map((id) => ({
    id,
    capabilities: { systemPrompt },
  }));
  return new SessionLauncher({
    runner: { mcpProxyUrl: () => null, providers: () => providers },
    projects: { get: () => null },
    home: "/tmp/codeden-home",
  } as unknown as LauncherDeps);
}

const ROLES: Role[] = ["agent", "pm", "orchestrator"];
const PROVIDERS = ["claude", "codex", "opencode", "cursor"] as ProviderId[];

describe("the worktree rule in every session's prompt (#235)", () => {
  it("reaches every role and provider, once, at the end", () => {
    for (const systemPrompt of [true, false]) {
      const l = launcher(systemPrompt);
      for (const role of ROLES) {
        for (const provider of PROVIDERS) {
          const text = l.sessionOptions({ ...sampleSession, role, provider }).systemPrompt ?? "";
          expect(text.endsWith(WORKTREE_RULE), `${role} ${provider}`).toBe(true);
          expect(text.split(WORKTREE_RULE)).toHaveLength(2);
        }
      }
    }
  });

  it("is added once", () => {
    expect(withWorktreeRule(withWorktreeRule("x"))).toBe(`x\n\n${WORKTREE_RULE}`);
  });

  it("says where commands run, where scratch goes and what is refused", () => {
    expect(WORKTREE_RULE).toContain("inside your own working folder");
    expect(WORKTREE_RULE).toContain("`git -C`");
    expect(WORKTREE_RULE).toContain("`../`");
    expect(WORKTREE_RULE).toContain("`.tmp/` folder inside your worktree");
    expect(WORKTREE_RULE).toContain("not in `/tmp`");
    expect(WORKTREE_RULE).toContain("`$TMPDIR`, which is your session's own temp folder");
    expect(WORKTREE_RULE).toContain("refused at every permission level");
    expect(WORKTREE_RULE).toContain(
      "Edit files with your file-edit tool, not with an inline script",
    );
    expect(WORKTREE_RULE.split(/\s+/).length).toBeLessThan(200);
  });
});
