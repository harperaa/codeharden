import { describe, expect, it } from "vitest";
import type { AcpToolState } from "../src/acp/items";
import { AcpPolicy } from "../src/acp/policy";
import { ClaudePolicy } from "../src/claude/permissions";
import { levelAllows } from "../src/codex/policy";
import { ghApiMethods, ghDestructive } from "../src/harden/gh-destructive";
import { classifyCommand, type RiskContext } from "../src/policy/risk";

/**
 * CodeHarden: GitHub CLI commands that take a whole repository away ask at every level, and other
 * deletes on GitHub only at Auto (`src/harden/gh-destructive.ts`). Everything else gh does is
 * judged as before.
 */

const posix: RiskContext = {
  cwd: "/work/repo",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  ownBranch: "codeden/task",
  currentBranch: () => "codeden/task",
};
const win: RiskContext = {
  cwd: "C:\\work\\repo",
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  shell: "powershell",
  ownBranch: "codeden/task",
  currentBranch: () => "codeden/task",
};

const ASKS: string[] = [
  "gh repo delete owner/name",
  "gh repo delete owner/name --yes",
  "gh repo delete --yes owner/name",
  "gh repo delete",
  "gh repo archive owner/name -y",
  "gh repo archive",
  "gh -R owner/name repo delete --yes",
  "GH_REPO=owner/name gh repo delete --yes",
  "command gh repo delete owner/name --yes",
  "env GH_REPO=o/r gh repo delete --yes",
  "sudo gh repo delete o/r --yes",
  "timeout 30 gh repo delete o/r --yes",
  "/usr/local/bin/gh repo delete o/r --yes",
  "GH REPO DELETE o/r --YES",
  "git status && gh repo delete o/r --yes",
  "false || gh repo archive o/r -y",
  "(gh repo delete o/r --yes)",
  "echo $(gh repo delete o/r --yes)",
  "x=`gh repo delete o/r --yes`",
  `bash -c "gh repo delete o/r --yes"`,
  `sh -c 'cd /tmp && gh repo delete o/r --yes'`,
  "echo o/r | xargs gh repo delete --yes",
  "if true; then gh repo delete o/r --yes; fi",
  "gh api -X DELETE repos/o/r",
  "gh api -XDELETE repos/o/r",
  "gh api -X=DELETE repos/o/r",
  "gh api -x delete repos/o/r",
  "gh api repos/o/r -X DELETE",
  "gh -X DELETE api repos/o/r",
  "gh api -X PATCH repos/o/r -f visibility=public",
  "gh api -X PATCH repos/o/r -F archived=true",
  "gh api --method PUT /repos/o/r",
  "gh api --method=patch repos/{owner}/{repo} -f private=false",
  "gh api -X PATCH repos/o/r/ -f name=other",
  // The repository, its owner and name written out or not.
  "gh api -X PATCH repos/$O/$R -F archived=true",
  "gh api -X PATCH repos/o/$R -F archived=true",
  "gh api -X PATCH repos/$REPO -F archived=true",
  `gh api graphql -f query='mutation { deleteRepository(input: {repositoryId: "x"}) { clientMutationId } }'`,
  `gh api graphql -F id=x -f query='mutation($id: ID!) { r: ArchiveRepository(input: {repositoryId: $id}) { clientMutationId } }'`,
  "gh api -X DELETE orgs/acme",
  "gh api -X DELETE repositories/42",
  // A part only known when it runs decides what is deleted.
  'gh api -X DELETE "$ENDPOINT"',
  "gh api -X DELETE repos/$REPO",
  'gh api -X DELETE "repos/o/r/$REST"',
  "gh api -X DELETE repos/o/r/issues/..",
];

/** Deletes that leave the repository: only Auto (and Supervised) asks. */
const ASKS_AT_AUTO: string[] = [
  "gh --repo owner/name release delete v1.0.0 --yes",
  "gh release delete v1.0.0 --cleanup-tag -y",
  "gh release delete-asset v1.0.0 app.zip -y",
  "gh release -R owner/name delete v1",
  "GH_TOKEN=x GH_HOST=github.com gh release delete v1 -y",
  "npm test; gh release delete v1 -y",
  "gh api --method DELETE repos/o/r/git/refs/heads/main",
  "gh api --method=DELETE repos/o/r/releases/123",
  "gh api --method=delete repos/o/r/git/refs/tags/v1",
  "gh api -iXDELETE repos/o/r/branches/main/protection",
  "gh api -X Delete /repos/{owner}/{repo}/actions/runs/1",
  "gh api -H 'Accept: application/vnd.github+json' --method DELETE user/keys/1",
  "gh api -X DELETE repos/$REPO/git/refs/heads/x",
  "gh api -X DELETE https://api.github.com/repos/o/r/labels/x",
];

const ASKS_POWERSHELL: string[] = [
  "gh repo delete owner/name --yes",
  "gh.exe repo delete owner/name --yes",
  "& gh repo delete owner/name --yes",
  "& 'C:\\Program Files\\GitHub CLI\\gh.exe' repo delete o/r --yes",
  "git status; gh api -X DELETE repos/o/r",
  "gh api --method DELETE repos/o/r",
  "$env:GH_REPO='o/r'; gh repo archive -y",
];

/** Commands whose verdict this change leaves as it was: no ask at any level but Supervised. */
const UNCHANGED: string[] = [
  "gh pr create --title t --body b",
  "gh pr create --title 'repo delete' --body 'gh repo delete'",
  "gh pr edit 12 --add-label ready",
  "gh pr merge 12 --merge",
  "gh issue create --title delete --body archive",
  "gh issue close 3",
  "gh issue comment 3 --body 'run gh repo delete'",
  "gh repo create o/new --private",
  "gh repo view o/r",
  "gh repo clone o/r",
  "gh release create v1 --notes x",
  "gh release view v1",
  "gh api repos/o/r",
  "gh api -X GET repos/o/r/pulls",
  "gh api --method GET repos/o/r",
  "gh api repos/o/r/issues -f title=x -f body=y",
  "gh api -X POST repos/o/r/issues -f title=x",
  "gh api --method POST repos/o/r/git/refs -f ref=refs/heads/x -f sha=abc",
  "gh api -X PATCH repos/o/r/issues/1 -f state=closed",
  "gh api -X PUT repos/o/r/pulls/1/merge",
  "gh api -X PATCH repos/$R/issues/$N -f state=closed",
  "gh api -X PATCH repos/$O/$R/issues/$N -f state=closed",
  "gh api -X PUT repos/o/$R/pulls/$N/merge",
  `gh api graphql -f query='query { repository(owner: "o", name: "r") { id } }'`,
  `gh api graphql -f query='mutation { unarchiveRepository(input: {repositoryId: "x"}) { clientMutationId } }'`,
  "gh api repos/o/r/issues -f title=deleteRepository",
  "gh api -f query=delete graphql",
  "git push origin codeden/task",
  "git push -u origin codeden/task",
  "echo gh repo delete o/r",
  "grep -rn 'gh repo delete' docs",
];

describe("destructive gh commands ask at every level", () => {
  it("asks about each form, in POSIX shells", () => {
    for (const command of ASKS) {
      expect(classifyCommand(command, posix), command).toMatchObject({
        risky: true,
        always: true,
      });
    }
  });

  it("asks about each form, in PowerShell", () => {
    for (const command of ASKS_POWERSHELL) {
      expect(classifyCommand(command, win), command).toMatchObject({ risky: true, always: true });
    }
  });

  it("asks at Supervised, Auto and Full, for every provider", () => {
    const run = (command: string): AcpToolState => ({
      toolCallId: "c",
      kind: "execute",
      rawInput: { command },
    });
    for (const command of ["gh repo delete o/r --yes", "gh api -X DELETE repos/o/r"]) {
      for (const level of ["supervised", "auto", "full"] as const) {
        const claude = new ClaudePolicy(level, posix);
        expect(claude.gate("Bash", { command }), `${level}: ${command}`).toMatchObject({
          ask: true,
          reason: expect.stringMatching(/gh/),
        });
        expect(new AcpPolicy(level, posix).decide(run(command)).kind, level).toBe("ask");
        expect(levelAllows(level, classifyCommand(command, posix)), level).toBe(false);
      }
    }
  });

  it("asks about a delete that leaves the repository at Auto, not at Full", () => {
    for (const command of ASKS_AT_AUTO) {
      const risk = classifyCommand(command, posix);
      expect(risk, command).toMatchObject({ risky: true, action: "other" });
      expect(risk, command).not.toHaveProperty("always");
      expect(new ClaudePolicy("auto", posix).gate("Bash", { command }).ask, command).toBe(true);
      for (const level of ["full", "unrestricted"] as const) {
        const claude = new ClaudePolicy(level, posix);
        expect(claude.gate("Bash", { command }).ask, `${level}: ${command}`).toBe(false);
      }
    }
  });

  it("leaves other gh commands, gh api reads and writes, and a plain push as they were", () => {
    for (const command of UNCHANGED) {
      expect(classifyCommand(command, posix).risky, command).toBe(false);
      for (const level of ["auto", "full"] as const) {
        const claude = new ClaudePolicy(level, posix);
        expect(claude.gate("Bash", { command }).ask, `${level}: ${command}`).toBe(false);
      }
    }
  });

  it("reads the methods gh api is given", () => {
    const methods = (line: string) => ghApiMethods(line.toLowerCase().split(" "));
    expect(methods("api -X DELETE x")).toEqual(["delete"]);
    expect(methods("api -XDELETE x")).toEqual(["delete"]);
    expect(methods("api -X=DELETE x")).toEqual(["delete"]);
    expect(methods("api -iXPATCH x")).toEqual(["patch"]);
    expect(methods("api --method=PUT x")).toEqual(["put"]);
    expect(methods("api --method GET x -f a=b")).toEqual(["get"]);
    expect(methods("api x -f a=b")).toEqual([]);
  });

  it("reads the command group both as gh does and plainly", () => {
    const reason = (line: string) => ghDestructive(line.split(" "));
    expect(reason("-r o/r repo delete")).toBeDefined();
    expect(reason("repo -- delete")).toBeDefined();
    expect(reason("repo view o/r")).toBeUndefined();
    expect(reason("api -x patch repos/o/r/issues/1")).toBeUndefined();
  });
});
