import { basename } from "node:path";
import { wordsOf } from "@codeden/providers";
import { isTool, type ProcessRow } from "@codeden/providers/processes";

export { endsWithCommand, isPersons, isWork, type Place } from "@codeden/providers/processes";

/**
 * How much of what an agent started a stop ends: see the rule itself (`belongs.ts` there). What runs
 * from its worktree, or nothing but the agent and its own MCP servers.
 */
export type Scope = "worktree" | "agent";

/** An MCP server that the agent starts for its session (`SessionOptions.toolServers`). */
export interface ToolServer {
  command: string;
  args: readonly string[];
}

/** Whether this is one of them, by exactly what its config says to start. */
export function isToolServer(row: ProcessRow, servers: readonly ToolServer[]): boolean {
  const words = wordsOf((row.commandLine ?? "").toLowerCase());
  const plain = (path: string) =>
    basename(path.toLowerCase().replaceAll("\\", "/")).replace(/\.(exe|cmd|bat)$/, "");
  return servers.some(({ command, args }) => {
    if (args.length === 0) return plain(words.at(-1) ?? "") === plain(command);
    const line = words.join(" ");
    const given = wordsOf(args.join(" ").toLowerCase()).join(" ");
    return line.includes(plain(command)) && line.endsWith(` ${given}`);
  });
}

/** Whether what such a server started is a part of it: a wrapper starts the server itself. */
export const isPartOfServer = (row: ProcessRow, servers: readonly ToolServer[]): boolean =>
  isTool(row) || isToolServer(row, servers);
