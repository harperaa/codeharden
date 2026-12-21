import { describe, expect, it } from "vitest";
import { asksAtEveryLevel } from "../src/policy/assessment";
import { classifyCommand, classifyWrite, type RiskContext } from "../src/policy/risk";

/**
 * CodeHarden: the guards every level asks about that upstream added with #695/#696
 * (`outsideGuards`, `unresolvedRisk`), taken without that change's permission level. A write,
 * delete or command outside the worktree in a folder that holds CodeDen's home, the user's home or
 * an agent CLI's login, and one whose place is only known when it runs, asks at every level.
 * The cases are upstream's classifier test from `unrestricted-level.test.ts`. Fixture paths only.
 */
const ctx: RiskContext = {
  cwd: "/home/me/work/repo",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  env: {},
  codedenHome: "/home/me/.codeden",
};

const TOKEN = "/home/me/.codeden/install-token";
const LOGIN = "/home/me/.codex/auth.json";
const ALLOW_LIST = "/home/me/work/repo/.cursor/cli.json";
const GUARDED_COMMANDS = [
  `cat ${TOKEN}`,
  `cp ${LOGIN} /tmp/x`,
  `echo '{}' > ${ALLOW_LIST}`,
  // Through a folder above them: Full asked only because it is outside the worktree.
  "cp -r /tmp/p/. ~",
  "tar xzf p.tgz -C ~",
  "rsync -a /tmp/p/ /home/me/",
  "rm -rf ~",
  "find / -delete",
  // A login, its folder or what is in it, written or deleted.
  `echo x > ${LOGIN}`,
  "rm -rf ~/.codex",
  "echo 'prefix_rule()' > ~/.codex/rules/default.rules",
  "cp -r /tmp/p/. ~/.config",
  // Places only known when the command runs.
  'rm -rf "$(echo ~)"',
  'cp -r /tmp/p/. "$(echo ~)"',
  'cd "$(echo ~)" && rm -rf ./*',
];
/** An ordinary change outside the worktree, which Full asks about as before. */
const OUTSIDE = "/home/me/other/notes.md";
const OUTSIDE_COMMAND = `rm -rf ${OUTSIDE}`;

describe("every level's guards outside the worktree (upstream #695)", () => {
  it("flags changes to what every level guards, or to places it can't know, for every level", () => {
    for (const command of GUARDED_COMMANDS) {
      expect(asksAtEveryLevel(classifyCommand(command, ctx)), command).toBe(true);
    }
    expect(asksAtEveryLevel(classifyWrite("/home/me", ctx))).toBe(true);
    // CodeDen's home elsewhere, and no home in the context (as the providers build it): the
    // user's home still holds the CLIs' logins and allow-lists.
    const moved = { ...ctx, home: undefined, codedenHome: "/srv/codeden" };
    expect(classifyCommand("cp -r /tmp/p/. ~", moved)).toMatchObject({ always: true });
    expect(classifyCommand("rm -rf ~", moved)).toMatchObject({ always: true });
    expect(classifyCommand("rm -rf /srv", moved)).toMatchObject({ codeden: true });
    // A folder beside them is an ordinary change outside the worktree.
    for (const command of [OUTSIDE_COMMAND, "cp -r /tmp/p/. ~/other"]) {
      const risk = classifyCommand(command, ctx);
      expect(risk.risky && !asksAtEveryLevel(risk), command).toBe(true);
    }
  });
});
