import type { ApprovalAction } from "@codeden/contracts";

/** What an approval is about, as the cards and the Den name it. */
export const approvalActionLabel: Record<ApprovalAction, string> = {
  command: "Command",
  file_change: "File change",
  outside_worktree: "Outside the worktree",
  network: "Network access",
  git_destructive: "Destructive git",
  secrets: "Secrets access",
  tool: "Tool",
  plan: "Plan",
  other: "Action",
};
