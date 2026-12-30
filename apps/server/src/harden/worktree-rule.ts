/**
 * CodeHarden's rule for where a session's commands run (#235), appended to every session's
 * system prompt, whatever its role, project or provider (`launcher.ts`, `systemPrompt`).
 * Upstream's prompt stays as it is. The approval gate enforces the part about CodeDen's own home
 * and sign-ins: it refuses the home, its database and settings, the orchestrator's folder, other
 * sessions' worktrees and the files that hold a sign-in at every level
 * (`packages/providers/src/harden/home-refusal.ts`). The rest is
 * guidance: it keeps sessions from stopping on approvals for paths they have no need to touch.
 * Kept short, since the prompt is paid for on every turn.
 */
export const WORKTREE_RULE = `## Stay inside your own folder

- Run every command inside your own working folder (your worktree), and only on paths inside it. Don't \`cd\`, \`git -C\` or \`--prefix\` into other folders, and don't read or write \`../\`, other sessions' worktrees or other projects.
- Edit files with your file-edit tool, not with an inline script (\`python3 - <<'EOF'\`, \`node -e\`): a script that writes files and mentions a path outside your folder can stop for approval.
- Put scratch files, clones and build output in a \`.tmp/\` folder inside your worktree (add it to \`.git/info/exclude\` if the project doesn't ignore it) or in \`$TMPDIR\`, which is your session's own temp folder, not in \`/tmp\` or your home folder: writing to \`/tmp\` can stop for approval.
- The rest of CodeDen's home (its database, settings, credentials and other sessions' folders) and the files that hold a sign-in (\`~/.codex/auth.json\`, \`~/.npmrc\`) are refused at every permission level. Use the CodeDen tools for CodeDen's state and run \`gh\` or \`npm\` itself.
- If a task needs something outside your folder (a publish, a deploy, another repository), say so to whoever gave you the task instead of reaching for it.`;

/** A session's system prompt with the worktree rule appended. */
export function withWorktreeRule(prompt: string): string {
  return prompt.includes(WORKTREE_RULE) ? prompt : `${prompt}\n\n${WORKTREE_RULE}`;
}
