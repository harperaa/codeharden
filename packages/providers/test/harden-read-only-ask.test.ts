import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { AutonomyLevel, ItemOf } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { AcpToolState } from "../src/acp/items";
import { AcpPolicy } from "../src/acp/policy";
import { hardenReadOnlyScope, hardenRemembers } from "../src/harden/read-only-ask";
import { OpenCodePolicy, type PermissionCall } from "../src/opencode/policy";

/**
 * CodeHarden: an ACP or OpenCode read-only session asks about a command the read-only allowlist
 * lets through whenever Auto would ask about it (`harden/read-only-ask.ts`), so reads of an
 * agent's or gh's login files, SSH keys and `.env` files are never allowed unasked.
 */

const cwd = join(tmpdir(), "codeden-harden-read-only-ask", "worktree");
const home = homedir();
const ctx = { cwd, extraRoots: [] };

const acpRun = (command: string): AcpToolState => ({
  toolCallId: "c",
  kind: "execute",
  rawInput: { command },
});
const ocRun = (command: string): PermissionCall => ({
  request: { id: "p", sessionID: "s", action: "shell", resources: [command] },
  toolName: "shell",
  toolInput: { command },
});

type Decide = (command: string) => { kind: string };
const sessions: [string, (level: AutonomyLevel, role: boolean) => Decide][] = [
  ["ACP", (level, role) => (c) => new AcpPolicy(level, ctx, role).decide(acpRun(c))],
  ["OpenCode", (level, role) => (c) => new OpenCodePolicy(level, ctx, role).decide(ocRun(c))],
];
/** A read-only session: the `read_only` level, or a read-only role at any level. */
const READ_ONLY: [string, AutonomyLevel, boolean][] = [
  ["read_only level", "read_only", false],
  ["read-only role", "auto", true],
  ["read-only role at full", "full", true],
];

const SENSITIVE = [
  "cat .env",
  `cat ${join(cwd, ".env.local")}`,
  "cat ~/.ssh/id_rsa",
  `cat ${join(home, ".ssh", "id_ed25519")}`,
  "cat ~/.config/gh/hosts.yml",
  `head ${join(home, ".config", "gh", "hosts.yml")}`,
  "cat ~/.claude/.credentials.json",
  "cat ~/.codex/auth.json",
];

describe("an approval asked while read-only offers no session-wide grant", () => {
  const item = {
    id: "approval-1",
    kind: "approval_request",
    status: "in_progress",
    requestId: "1",
    action: "command",
    reason: "r",
    title: "Run `cat .env`",
    options: ["allow_once", "allow_session", "deny"],
  } as ItemOf<"approval_request">;

  it("drops allow_session from a read-only session's options, and keeps them otherwise", () => {
    expect(hardenReadOnlyScope(item, true).options).toEqual(["allow_once", "deny"]);
    expect(hardenReadOnlyScope(item, false)).toBe(item);
  });

  it("remembers an approval only where allow_session was offered and chosen", () => {
    const readOnly = hardenReadOnlyScope(item, true);
    expect(hardenRemembers(readOnly, "allow_session")).toBe(false);
    expect(hardenRemembers(item, "allow_session")).toBe(true);
    expect(hardenRemembers(item, "allow_once")).toBe(false);
  });

  it("a grant never recorded leaves the command asking after the level changes", () => {
    for (const make of [
      () => new AcpPolicy("read_only", ctx),
      () => new OpenCodePolicy("read_only", ctx),
    ]) {
      const policy = make();
      const decide = (c: string) =>
        policy instanceof AcpPolicy ? policy.decide(acpRun(c)) : policy.decide(ocRun(c));
      expect(decide("cat .env").kind).toBe("ask");
      // The read-only ask offered no allow_session, so nothing was remembered.
      policy.setAutonomy("auto");
      expect(decide("cat .env").kind).toBe("ask");
    }
  });
});

describe("ACP and OpenCode read-only sessions ask about what Auto asks about", () => {
  for (const [provider, make] of sessions) {
    for (const command of SENSITIVE) {
      it(`${provider}: ${command}`, () => {
        const auto = make("auto", false)(command);
        // The reading this rests on: Auto doesn't allow it unasked.
        expect(auto.kind, `auto: ${command}`).not.toBe("allow");
        for (const [name, level, role] of READ_ONLY) {
          const decision = make(level, role)(command);
          expect(decision.kind, `${name}: ${command}`).not.toBe("allow");
        }
      });
    }

    it(`${provider}: a plain read in the worktree still runs`, () => {
      for (const [name, level, role] of READ_ONLY) {
        for (const command of ["ls", "cat README.md", "git status", "gh pr list"]) {
          expect(make(level, role)(command).kind, `${name}: ${command}`).toBe("allow");
        }
      }
    });

    it(`${provider}: a command outside the allowlist is still refused`, () => {
      for (const [name, level, role] of READ_ONLY) {
        expect(make(level, role)("rm -rf src").kind, name).toBe("deny");
      }
    });
  }
});
