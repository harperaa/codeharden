import { type RiskAssessment, SAFE } from "../policy/assessment";
import { scriptTextUse } from "./script-text";

/**
 * CodeHarden (#235): an interpreter's inline script (`python3 - <<'EOF'`, `node -e "…"`) that
 * names a path in a string literal. Upstream takes every such literal for a file the script reads
 * and, when the script writes anything, for one it writes. Agents edit files of the worktree with
 * such scripts, and the literal is often text they put into one.
 *
 * So the verdict is lowered where the script uses the literal, or the name it is stored in, solely
 * as text it writes or replaces (`./script-text`): a path in quotes inside a longer text isn't
 * asked about, and a literal of its own is an ordinary risk, which only Auto asks about. Every
 * other use keeps upstream's verdict. What every level guards keeps it too, but for the sign-ins,
 * which are refused (`./login-files`): one that is only text isn't touched, and one that is only
 * looked for in a text is asked about, as upstream does.
 */

const mention = (target: string) =>
  `Runs an inline script that writes files and mentions ${target}, outside the worktree`;

/**
 * The verdict on `target`, a literal of the inline script `code`, from the one given for writing
 * it (`write`), with a reason that says what was seen. `unrefused`: the verdict without the
 * refusal of the user's own sign-ins (`PathContext.settingUp`).
 */
export function inlineScriptWrite(
  target: string,
  write: RiskAssessment,
  code: string,
  unrefused: () => RiskAssessment,
): RiskAssessment {
  if (!write.risky || write.reason !== `Writes ${target}, outside the worktree`) return write;
  const reason = mention(target);
  const guarded = write.codeden || write.always || write.action !== "outside_worktree";
  if (guarded && !write.login) return { ...write, reason };
  const use = scriptTextUse(code, target);
  if (use === "quoted") return SAFE;
  if (use === "text") return { risky: true, action: "other", reason };
  return use === "searched" && write.login
    ? { ...asked(unrefused()), reason }
    : { ...write, reason };
}

/** The same for reading `item`, which only changes a refusal (`./login-files`). */
export function inlineScriptRead(item: string, read: RiskAssessment, code: string): RiskAssessment {
  if (!read.risky || !read.login) return read;
  const use = scriptTextUse(code, item);
  if (use === "quoted") return SAFE;
  const reason = `Runs an inline script that mentions ${item}`;
  if (use === "text") return { risky: true, action: "secrets", reason };
  return use === "searched" ? { ...asked(read), reason } : read;
}

/** `risk` as upstream has it: asked about, not refused. */
function asked(risk: RiskAssessment): RiskAssessment & { risky: true } {
  if (!risk.risky) return { risky: true, action: "other", reason: "" };
  const { login: _, ...rest } = risk;
  return rest;
}
