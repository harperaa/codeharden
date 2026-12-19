import type { RiskAssessment } from "../policy/assessment";

/**
 * CodeHarden (#235): the reason given when an interpreter's inline script (`python3 - <<'EOF'`,
 * `node -e "…"`) writes files and names a path outside the worktree in a string literal. The
 * script can't be read for where it writes, so the literal still asks, as it does upstream; only
 * the text changes, to say that it is a path the script mentions, which is what the person
 * deciding has to check. The verdict (its action, `codeden` and `always`) is the one given.
 */
export function inlineScriptWrite(target: string, write: RiskAssessment): RiskAssessment {
  if (!write.risky || write.reason !== `Writes ${target}, outside the worktree`) return write;
  return {
    ...write,
    reason: `Runs an inline script that writes files and mentions ${target}, outside the worktree`,
  };
}
