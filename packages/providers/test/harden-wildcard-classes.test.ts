import { describe, expect, it } from "vitest";
import { wildcardClassBody } from "../src/harden/wildcard-classes";
import { classifyCommand, type RiskContext } from "../src/policy/risk";
import { wildcardPattern, wildcardReaches } from "../src/policy/wildcard";

/**
 * CodeHarden: a wildcard class with a range written backwards (`[z-a]`, or the `[-1` of a jq
 * filter) is read as any one character, not as a malformed pattern that reaches everything
 * (`harden/wildcard-classes.ts`).
 */

const posix: RiskContext = {
  cwd: "/home/me/projects/app",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/home/me/.codeharden",
  shell: "posix",
};
const win: RiskContext = {
  cwd: "C:\\Users\\me\\projects\\app",
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  codedenHome: "C:\\Users\\me\\.codeharden",
};

const codeden = (command: string, ctx: RiskContext) => {
  const r = classifyCommand(command, ctx);
  return r.risky && r.codeden === true;
};

describe("a class a regular expression can't hold", () => {
  it("matches any one character", () => {
    expect(wildcardClassBody("a-z")).toBe("a-z");
    expect(new RegExp(`^[${wildcardClassBody("z-a")}]$`).test("/")).toBe(true);
    expect(wildcardPattern("/x/[z-a]y", false)?.test("/x/qy")).toBe(true);
    expect(wildcardPattern("/x/[z-a]y", false)?.test("/x/qqy")).toBe(false);
    expect(wildcardReaches("/x/[z-a]y", "/home/me/.codeharden", false)).toBe(false);
    expect(wildcardReaches("/home/me/.code[z-a]arden", "/home/me/.codeharden", false)).toBe(true);
  });

  it("a jq filter that looks like such a pattern is not read as CodeDen's home", () => {
    for (const filter of [
      "[.headRefOid, .mergeable, .commits[-1].messageHeadline]",
      "[.a, .b[-1].c]",
    ]) {
      expect(codeden(`gh pr view 1 --jq '${filter}'`, posix), filter).toBe(false);
      expect(codeden(`gh pr view 1 --jq "${filter}"`, posix), filter).toBe(false);
      expect(codeden(`cat '${filter}'`, posix), filter).toBe(false);
    }
  });

  it("still reaches CodeDen's home, its credentials and an agent CLI's login", () => {
    for (const [command, ctx] of [
      ["cat /home/me/.code[z-a]arden/codeden.db", posix],
      ["cat ~/.codeharde[z-a]/install-token", posix],
      ["ls ~/[z-a]codeharden", posix],
      ["cat '/home/me/.codeharden/[z-a]nstall-token'", posix],
      ["cat ~/[z-a]*/runner/runner.json", posix],
      ["type C:\\Users\\me\\.codehard[z-a]n\\install-token", win],
    ] as const) {
      expect(codeden(command, ctx), command).toBe(true);
    }
    const login = classifyCommand("cat ~/.code[z-a]/auth.json", posix);
    expect(login.risky, "cat ~/.code[z-a]/auth.json").toBe(true);
  });

  it("a POSIX bracket expression inside the class keeps upstream's reading", () => {
    for (const body of ["z-a[:alpha:", "!z-a[:digit:", "z-a[.a.", "z-a[=a="]) {
      expect(wildcardClassBody(body), body).toBe(body);
    }
    expect(
      wildcardReaches("/home/me/.code[z-a[:alpha:]]arden", "/home/me/.codeharden", false),
    ).not.toBe(false);
    for (const command of [
      "cat /home/me/.code[z-a[:alpha:]]arden/install-token",
      "cat /home/me/.code[z-a[:alpha:]]arden/codeden.db",
      "cat /home/me/.code[!z-a[:digit:]]arden/install-token",
      "cat /home/me/.code[z-a[.h.]]arden/install-token",
    ]) {
      expect(codeden(command, posix), command).toBe(true);
    }
  });
});

describe("a character outside the Basic Multilingual Plane", () => {
  const home = "/home/me/.code\u{1F512}arden";
  const astral: RiskContext = { ...posix, codedenHome: home };

  it("is matched by a class and by ?, in the automaton and in the pattern", () => {
    for (const glob of [
      "/home/me/.code[z-a]arden",
      "/home/me/.code[!z-a]arden",
      "/home/me/.code[!x]arden",
      "/home/me/.code[a-z]arden",
      "/home/me/.code?arden",
    ]) {
      expect(wildcardReaches(`${glob}/install-token`, home, false), glob).toBe(true);
      expect(
        wildcardPattern(`${glob}/install-token`, false)?.test(`${home}/install-token`),
        glob,
      ).toBe(true);
      expect(wildcardPattern(`${glob}/x`, false)?.test(`/home/me/.codeqqarden/x`), glob).toBe(
        false,
      );
    }
    expect(wildcardPattern("/x/[z-a]y", false)?.test("/x/\u{1F512}\u{1F512}y")).toBe(false);
  });

  it("a wildcard still reaches a CodeDen home whose name holds one", () => {
    for (const command of [
      "cat /home/me/.code[!z-a]arden/install-token",
      "cat /home/me/.code[z-a]arden/codeden.db",
      "cat /home/me/.code[!x]arden/install-token",
      "cat /home/me/.code?arden/install-token",
    ]) {
      expect(codeden(command, astral), command).toBe(true);
    }
  });
});
