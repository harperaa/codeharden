import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunnerAgents } from "@codeden/contracts";
import type { AgentProcess } from "@codeden/providers";

const fileIn = (home: string) => join(home, "runner", "agents.json");

/** What the last runner of this home wrote; nothing when it can't be read. */
export function readAgentRecords(home: string): RunnerAgents {
  try {
    return RunnerAgents.parse(JSON.parse(readFileSync(fileIn(home), "utf8")));
  } catch {
    return [];
  }
}

/** Writes the runner's agents down whenever a process of one starts or ends (`RunnerAgents`). */
export class AgentRecords {
  private isStopped = false;

  constructor(
    private readonly home: string,
    private readonly log: (message: string) => void = () => {},
  ) {}

  save(agents: readonly { cwd: string; isInWorktree: boolean; running: AgentProcess[] }[]): void {
    if (this.isStopped) return;
    const records: RunnerAgents = agents
      .filter(({ running }) => running.length > 0)
      .map(({ cwd, isInWorktree, running }) => ({
        ...{ cwd, isInWorktree },
        processes: running.map(({ pid, startedAt, behind }) => ({ pid, startedAt, behind })),
      }));
    const file = fileIn(this.home);
    try {
      writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(records), { mode: 0o600 });
      renameSync(`${file}.${process.pid}.tmp`, file);
    } catch (error) {
      this.log(`could not write down the agents: ${(error as Error).message}`);
    }
  }

  /** Another runner took the home over, and the file with it. */
  stop(): void {
    this.isStopped = true;
  }
}
