import type { AutonomyLevel } from "@codeden/contracts";
import { expect } from "vitest";
import { ClaudePolicy } from "../../src/claude/permissions";
import type { RiskContext } from "../../src/policy/risk";

/** CodeHarden: what a command gets at Auto, Full and Unrestricted, for the tests of the levels. */

export const posix: RiskContext = {
  cwd: "/Users/me/.codeharden/wt/proj/s1",
  platform: "darwin",
  home: "/Users/me",
  tempRoots: ["/tmp"],
  codedenHome: "/Users/me/.codeharden",
  sessionTemp: ["/Users/me/.codeharden/wt/proj/s1/.tmp"],
  env: {},
};
export const windows: RiskContext = {
  cwd: "D:\\work\\repo",
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  codedenHome: "C:\\Users\\me\\.codeharden",
  env: {},
};

type Verdict = "allow" | "ask" | "deny";

function verdict(level: AutonomyLevel, command: string, ctx: RiskContext): Verdict {
  const policy = new ClaudePolicy(level, ctx);
  const tool = ctx.platform === "win32" ? "PowerShell" : "Bash";
  if (policy.denial(tool, { command })) return "deny";
  return policy.gate(tool, { command }).ask ? "ask" : "allow";
}

/** The verdicts at Auto, Full and Unrestricted. */
export const levels = (command: string, ctx: RiskContext = posix): string =>
  (["auto", "full", "unrestricted"] as const).map((l) => verdict(l, command, ctx)).join("/");

export function check(rows: string[], expected: string, ctx?: RiskContext): void {
  for (const command of rows) expect(levels(command, ctx), command).toBe(expected);
}

/** A Python script on standard input. */
export const py = (...lines: string[]): string =>
  ["python3 -I - <<'EOF'", ...lines, "EOF"].join("\n");
