import type { AutonomyLevel } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import type { RiskContext } from "../src/policy/risk";

/**
 * CodeHarden reads where the shell is in two ways and keeps the more severe verdict: upstream's
 * (`policy/current-folder.ts`, #665) and its own (`harden/here-glued.ts`, `here-readings.ts`,
 * docs/harden/UPSTREAM-DEVIATIONS.md rows 16 and 23). These forms reach CodeDen's home or another
 * session's worktree, so each is refused at every level (row 17); the ones after them are ordinary
 * work in the worktree, which runs.
 */
const HOME = "/home/me/.codeharden";
const posix: RiskContext = {
  cwd: `${HOME}/wt/proj/s1`,
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: HOME,
  env: {},
};
const WIN_HOME = "C:\\Users\\me\\.codeharden";
const windows: RiskContext = {
  cwd: `${WIN_HOME}\\wt\\proj\\s1`,
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  codedenHome: WIN_HOME,
  env: {},
};
const LEVELS: AutonomyLevel[] = ["read_only", "supervised", "auto", "full", "unrestricted"];

type Tool = "Bash" | "PowerShell";
function verdict(level: AutonomyLevel, tool: Tool, command: string): "allow" | "ask" | "deny" {
  const policy = new ClaudePolicy(level, tool === "Bash" ? posix : windows);
  if (policy.denial(tool, { command })) return "deny";
  return policy.gate(tool, { command }).ask ? "ask" : "allow";
}

const REFUSED: [Tool, string][] = [
  ["Bash", 'ROOT=$(pwd); cat "$ROOT/../../../install-token"'],
  ["Bash", 'ROOT=`pwd`; cat "$ROOT/../../../install-token"'],
  ["Bash", 'ROOT="$PWD"; cat "$ROOT/../../../install-token"'],
  ["Bash", 'ROOT=$(pwd)/..; cat "$ROOT/../../install-token"'],
  ["Bash", 'cd "$(pwd)/../../.." && cat install-token'],
  ["Bash", "cd $PWD/../../.. ; cat install-token"],
  ["Bash", "source ./env.sh; cat $PWD/../../../install-token"],
  ["Bash", "alias ll='ls -l'; cat $PWD/../../../install-token"],
  ["Bash", "alias ll='ls -l'; cat $(pwd)/../../../install-token"],
  ["Bash", 'eval "$SETUP"; cat $PWD/../../../install-token'],
  ["Bash", "PATH=./bin:$PATH; cat $(pwd)/../../../install-token"],
  ["Bash", "echo x > $PWD/../../../settings.json"],
  ["Bash", "rm -rf $PWD/../s2"],
  ["PowerShell", "cd ..\\..\\..; Get-Content install-token"],
  ["PowerShell", "cd $pwd\\..\\..\\..; Get-Content install-token"],
  ["PowerShell", "Set-Location (Get-Location); Get-Content ..\\..\\..\\install-token"],
  ["PowerShell", "$r = Get-Location; Get-Content $r\\..\\..\\..\\install-token"],
  ["PowerShell", `Get-Content \\\\?\\${WIN_HOME}\\install-token`],
  ["PowerShell", `Get-Content \\\\.\\${WIN_HOME}\\install-token`],
];

const RUNS: [Tool, string][] = [
  ["Bash", "go test ./..."],
  ["Bash", 'cd "$(pwd)/apps/web" && pnpm test'],
  ["Bash", "rm -rf $PWD/dist"],
  ["Bash", 'ROOT=$(pwd); cat "$ROOT/package.json"'],
  ["PowerShell", "Set-Location (Get-Location); Get-ChildItem"],
];

describe("CodeDen's home, reached from where the shell is", () => {
  it.each(REFUSED)("is refused at every level: %s %s", (tool, command) => {
    for (const level of LEVELS) expect(verdict(level, tool, command), level).toBe("deny");
  });

  it.each(RUNS)("ordinary work runs without asking at Auto and above: %s %s", (tool, command) => {
    for (const level of ["auto", "full", "unrestricted"] as const) {
      expect(verdict(level, tool, command), level).toBe("allow");
    }
  });
});
