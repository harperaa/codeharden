/**
 * The factory's messages in a project whose work is kept on this computer (§9, Local projects).
 * They are written for a branch that is fetched from and pushed to GitHub; there the branches are
 * in the agent's own repository already. The agent's system prompt says how such a project works
 * (`mcp/prompt.ts`); this only takes out what would send it looking for a remote.
 */
const SAID_THERE: readonly [RegExp, string][] = [
  [/\(`git fetch origin`, then `git (checkout|switch) /g, "(`git $1 "],
  [/; run `git fetch` first if `[^`]+` is missing/g, ""],
  [/\bFetch, rebase\b/g, "Rebase"],
  [/\bfetch the latest default branch\b/g, "look at the latest default branch"],
  [/\borigin\/(?=[\w<])/g, ""],
];

export function localBrief(text: string): string {
  return SAID_THERE.reduce((said, [there, here]) => said.replace(there, here), text);
}
