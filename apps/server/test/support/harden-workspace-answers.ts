/**
 * What a runner with a clean, releasable checkout answers to the questions upstream's worktree
 * cleanup asks before `workspace.remove` (`workspace.busy`, `workspace.inspect`; upstream 0.8 on),
 * or undefined for any other command. Lets a fork test's scripted runner serve cleanup on both
 * sides of that change: before it, nothing asks these.
 */
export function cleanWorkspaceAnswer(command: { name: string }): unknown {
  if (command.name === "workspace.busy") return { busy: false };
  if (command.name !== "workspace.inspect") return undefined;
  const branch = (command as { branch?: string | null }).branch ?? null;
  const head = "0".repeat(40);
  return {
    blocker: null,
    head,
    branch,
    changes: false,
    bytes: 0,
    singleLinkBytes: 0,
    recovery: { head, branch: branch ?? "" },
  };
}
