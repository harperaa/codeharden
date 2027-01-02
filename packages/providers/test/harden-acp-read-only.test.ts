import { describe, expect, it } from "vitest";
import type { AcpToolState } from "../src/acp/items";
import { AcpPolicy } from "../src/acp/policy";

const ctx = { cwd: "/work/project", extraRoots: [] };
const run = (command: string): AcpToolState => ({
  toolCallId: "c",
  kind: "execute",
  rawInput: { command },
});

const JQ = `gh pr view 1 --jq '.title | ascii_upcase'`;

describe("ACP read-only commands", () => {
  it("lets a manager inspect with a quoted jq pipe off Windows, and still refuses writes", () => {
    const manager = new AcpPolicy("auto", ctx, true);
    const readOnly = new AcpPolicy("read_only", ctx);
    expect(manager.decide(run("git pull")).kind).toBe("deny");
    expect(manager.decide(run("git fetch")).kind).toBe("deny");
    expect(manager.decide(run("git merge origin/main")).kind).toBe("deny");
    expect(readOnly.decide(run("git pull")).kind).toBe("deny");
    if (process.platform === "win32") {
      expect(manager.decide(run(JQ)).kind).toBe("deny");
      expect(readOnly.decide(run(JQ)).kind).toBe("deny");
    } else {
      expect(manager.decide(run(JQ)).kind).toBe("allow");
      expect(readOnly.decide(run(JQ)).kind).toBe("allow");
    }
    expect(manager.decide(run("gh pr view 1 --json title")).kind).toBe("allow");
    expect(manager.decide(run("gh pr view 1 --json title | tee /tmp/pr")).kind).toBe("deny");
    expect(readOnly.decide(run("gh pr view 1 --json title | tee /tmp/pr")).kind).toBe("deny");
  });
});
