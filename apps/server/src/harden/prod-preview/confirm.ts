import type { Exec } from "../../services/exec";
import type { GitFacts } from "./git-facts";

/**
 * A confirmation on this computer's own screen (`docs/codeharden-prod-preview.md`, "The
 * credentials option"). Switching the credentials option on, and every start that lets a preview
 * read your stored credentials, are asked again in a dialog of the operating system's, which the
 * app's server shows itself. A request is not enough: anything that holds the app's install token
 * (an agent that read it, a script) can send the same requests as the app's own page, but it can't
 * click this dialog's button. The answer is a yes only when the person clicked Allow.
 */

export interface ConfirmRequest {
  title: string;
  message: string;
  /** The label of the button that says yes. */
  allow: string;
}

/** Ask the person at this computer; true only for a click on `allow`. */
export type LocalConfirm = (request: ConfirmRequest) => Promise<boolean>;

/** How long the dialog waits for an answer before it counts as a no. */
export const CONFIRM_SECONDS = 120;

/**
 * The dialog's AppleScript. The texts are the script's arguments (`argv`), never part of its
 * source, so nothing in them is read as script. Cancel is the default button: Return says no.
 */
const SCRIPT = [
  "on run argv",
  "set answer to display dialog (item 2 of argv) with title (item 1 of argv) " +
    'buttons {"Cancel", (item 3 of argv)} default button "Cancel" cancel button "Cancel" ' +
    `with icon caution giving up after ${CONFIRM_SECONDS}`,
  'if gave up of answer then return ""',
  "return button returned of answer",
  "end run",
];

/** The macOS dialog, through `osascript`. Cancel, a timeout or any failure is a no. */
export function macConfirm(exec: Exec): LocalConfirm {
  return async ({ title, message, allow }) => {
    const args = SCRIPT.flatMap((line) => ["-e", line]);
    const res = await exec("osascript", [...args, title, message, allow], {
      timeoutMs: (CONFIRM_SECONDS + 15) * 1000,
    });
    return res.code === 0 && res.stdout.trim() === allow;
  };
}

/** The confirmation this platform can show, or null when it has none (then nothing is allowed). */
export function localConfirmFor(platform: NodeJS.Platform, exec: Exec): LocalConfirm | null {
  return platform === "darwin" ? macConfirm(exec) : null;
}

/** Why the credentials option can't be used where the app can't ask on the screen. */
export const NO_LOCAL_CONFIRM =
  "The credentials option needs a confirmation in a dialog on this computer's screen, which the app can show only on macOS.";

/** What the dialog asks before the credentials option is switched on. */
export const CREDENTIALS_OPTION_REQUEST: ConfirmRequest = {
  title: "Prod preview: offer your stored credentials",
  message:
    "Let prod previews offer to read your stored credentials? A prod preview runs a branch's code as you; with this on, a start can let that code's server read your stored sign-ins, after you allow that start in a dialog like this one. Choose Allow only if you switched this on yourself.",
  allow: "Allow",
};

/** What the dialog asks before a start with credentials: the branch, the commit, what changed. */
export function credentialsStartRequest(
  git: Pick<GitFacts, "branch" | "head" | "changed" | "baseRepository">,
  protectedChanged: string[] | null,
): ConfirmRequest {
  const what = `${git.branch ?? "This session's branch"} at commit ${git.head?.slice(0, 12) ?? "?"}`;
  const count = git.changed?.length ?? 0;
  const base = git.baseRepository ? `the base branch of ${git.baseRepository}` : "the base branch";
  const changed =
    git.changed === null
      ? `What it changes from ${base} couldn't be told.`
      : `It changes ${count} file${count === 1 ? "" : "s"} from ${base}.`;
  const named = protectedChanged?.length
    ? ` Among them, files that handle credentials or decide what runs: ${protectedChanged.slice(0, 5).join(", ")}${protectedChanged.length > 5 ? ", …" : ""}.`
    : "";
  return {
    title: "Prod preview with your credentials",
    message: `Build and run ${what} with read access to your stored credentials and your GitHub sign-in? ${changed}${named} Its code runs as you. Choose Allow only if you started this yourself, just now, in the app.`,
    allow: "Allow",
  };
}
