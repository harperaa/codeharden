import type { RunnerAgents } from "@codeden/contracts";
import { AgentTree } from "./agent-tree";
import { endThenList, type Round } from "./end";
import type { ProcessRow } from "./inside";

/** An agent's start was noted a moment after the system's own time of it, which may be rounded. */
const NOTED_WITHIN_MS = 3_000;
/** What an agent left in its worktree gets this long to be ended. */
const TREE_MS = 8_000;

/**
 * Ends a runner that doesn't answer or doesn't end: another one is about to run the same sessions in
 * the same worktrees. Nobody is left to ask, so it goes by what the runner wrote down
 * (`agent-records.ts`): its agents end, and what runs from a worktree of theirs, by the same rule as
 * with any stop (`belongs.ts`). Everything else that runs under it is left, terminals and what a
 * person runs in them included.
 */
export async function endRunner(
  runner: ProcessRow,
  records: RunnerAgents,
  round: Round = endThenList,
): Promise<void> {
  const rows = await round([]);
  const agents = records.flatMap(({ cwd, isInWorktree, processes }) => {
    const running = processes.flatMap((noted) => {
      const row = rows.find((r) => r.pid === noted.pid);
      const startedAt = row?.startedAt ?? null;
      // Another process may have the id by now.
      if (startedAt === null || Math.abs(noted.startedAt - startedAt) > NOTED_WITHIN_MS) return [];
      return [{ ...noted, startedAt, endedAt: undefined as number | undefined }];
    });
    if (running.length === 0) return [];
    const since = runner.startedAt ?? undefined;
    const tree = new AgentTree(() => running, { dir: cwd, round, ...(since ? { since } : {}) });
    return [{ running, tree, isInWorktree }];
  });
  await Promise.all(agents.map(({ tree }) => tree.look()));
  const { pid, startedAt } = runner;
  await round([
    ...(startedAt === null ? [] : [{ pid, startedAt }]),
    ...agents.flatMap(({ running }) => running),
  ]);
  for (const { running } of agents) for (const own of running) own.endedAt = Date.now();
  await Promise.all(
    agents.map(({ tree, isInWorktree }) => tree.end(isInWorktree ? "worktree" : "agent", TREE_MS)),
  );
}
