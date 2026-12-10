import { CODEDEN_CREDENTIAL_FILES } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { assessClaudeTool } from "../src/claude/tools";
import { withoutPrefix } from "../src/harden/windows-names";
import { asksAtEveryLevel, touchesCodeden } from "../src/policy/assessment";
import {
  classifyCommand,
  classifyGlob,
  classifyRead,
  classifyWrite,
  type RiskAssessment,
  type RiskContext,
} from "../src/policy/risk";

/**
 * CodeHarden: the app's home in the other ways Windows names a path
 * (`src/harden/windows-names.ts`), read in a Windows context on any machine.
 */

const [credential = ""] = CODEDEN_CREDENTIAL_FILES;
const asks = (r: RiskAssessment) => r.risky && asksAtEveryLevel(r);

const win: RiskContext = {
  cwd: "C:\\Users\\me\\.codeden\\wt\\proj\\s1",
  home: "C:\\Users\\me",
  codedenHome: "C:\\Users\\me\\.codeden",
  platform: "win32",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  env: {},
};
const harden: RiskContext = {
  ...win,
  cwd: "C:\\Users\\me\\.codeharden\\wt\\proj\\s1",
  codedenHome: "C:\\Users\\me\\.codeharden",
};

describe("withoutPrefix", () => {
  it("gives the plain form of a device, extended or own-share path", () => {
    expect(withoutPrefix("\\\\?\\C:\\x")).toBe("C:\\x");
    expect(withoutPrefix("\\\\.\\c:\\x")).toBe("c:\\x");
    expect(withoutPrefix("\\??\\C:\\x")).toBe("C:\\x");
    expect(withoutPrefix("\\?\\C:\\x")).toBe("C:\\x");
    expect(withoutPrefix("//?/C:/x")).toBe("C:/x");
    expect(withoutPrefix("\\\\localhost\\c$\\x")).toBe("C:\\x");
    expect(withoutPrefix("\\\\127.0.0.1\\D$")).toBe("D:\\");
    expect(withoutPrefix("\\\\?\\C:")).toBe("C:\\");
    expect(withoutPrefix("\\\\?\\UNC\\localhost\\C$\\x")).toBe("C:\\x");
    expect(withoutPrefix("\\\\server\\C$\\x")).toBe("\\\\server\\C$\\x");
  });
});

describe("the app's home in another Windows form", () => {
  const paths = [
    `\\\\?\\C:\\Users\\me\\.codeden\\${credential}`,
    `\\\\.\\C:\\Users\\me\\.codeden\\${credential}`,
    `\\\\?\\UNC\\localhost\\C$\\Users\\me\\.codeden\\${credential}`,
    `\\\\localhost\\C$\\Users\\me\\.codeden\\${credential}`,
    `\\\\127.0.0.1\\c$\\Users\\me\\.codeden\\${credential}`,
    `C:\\Users\\me\\.codeden.\\${credential}`,
    `C:\\Users\\me\\.codeden \\${credential}`,
    `C:\\Users\\me\\.codeden. .\\${credential}`,
    `C:\\Users\\me\\CODEDE~1\\${credential}`,
    `C:\\Users\\ME~1\\.codeden\\${credential}`,
    `C:\\Users\\me\\CO1A2B~1\\${credential}`,
    "\\\\?\\C:\\Users\\me\\.codeden\\codeden.db",
  ];

  it("asks for it at every level", () => {
    for (const path of paths) {
      expect(asks(classifyRead(path, win)), path).toBe(true);
      expect(asks(classifyWrite(path, win)), path).toBe(true);
      expect(asks(classifyCommand(`type "${path}"`, win)), path).toBe(true);
    }
    expect(asks(classifyGlob("\\\\?\\C:\\Users\\me\\.codeden\\*", undefined, win))).toBe(true);
    expect(asks(classifyRead(`C:\\Users\\me\\CODEHA~1\\${credential}`, harden))).toBe(true);
  });

  it("asks for a folder on the way to it", () => {
    for (const path of [
      "\\\\?\\C:\\Users\\me",
      "\\\\localhost\\C$\\Users",
      "C:\\Users\\ME~1",
      "\\\\.\\C:\\",
      "\\\\localhost\\C$",
      "\\\\?\\C:",
    ]) {
      expect(asks(classifyRead(path, win)), path).toBe(true);
      expect(asks(assessClaudeTool("Grep", { pattern: "x", path }, win)), path).toBe(true);
    }
    expect(asks(classifyCommand("dir /s \\\\?\\C:\\Users\\me", win))).toBe(true);
    expect(asks(classifyCommand("findstr /s token C:\\Users\\ME~1\\*", win))).toBe(true);
    expect(asks(classifyCommand("findstr /s token \\\\localhost\\C$", win))).toBe(true);
  });

  it("leaves other folders and the session's own worktree as they were", () => {
    for (const cmd of [
      "git diff HEAD~1",
      "git log HEAD~3..HEAD",
      "type src\\a.ts.",
      "dir build.",
    ]) {
      expect(asks(classifyCommand(cmd, win)), cmd).toBe(false);
    }
    for (const path of [
      "\\\\?\\C:\\Users\\me\\.codeden\\wt\\proj\\s1\\src\\a.ts",
      "C:\\Users\\me\\.codeden\\wt\\proj\\s1\\src.\\a.ts",
      "\\\\?\\C:\\Windows\\win.ini",
      "C:\\PROGRA~1\\x\\readme.txt",
      "\\\\server\\C$\\Users\\me\\x.txt",
    ]) {
      expect(touchesCodeden(classifyRead(path, win)), path).toBe(false);
    }
  });
});
