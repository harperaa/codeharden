import {
  type Tutorial,
  type TutorialProblem,
  tutorialMomentId,
  withoutBidi,
} from "@codeden/contracts";
import { LABELS } from "./labels";
import {
  askQuestion,
  connectedQuestion,
  darkQuestion,
  endQuestion,
  type GuideOption,
  type GuideQuestion,
  isKeptHere,
  keepHere,
  leaveQuestion,
  leaveStopped,
  lookQuestion,
  offerQuestion,
  placeQuestion,
  STOPPED,
  settingsQuestion,
  startApp,
  stoppedQuestion,
  visionQuestion,
  waysOut,
} from "./questions";
import { questionId } from "./script";

export interface OpenQuestion extends GuideQuestion {
  /** The line it becomes once answered (`script.ts`), then what makes this one of it special. */
  id: string;
}

/** The moments that bring the tutorial to the question of a step. */
const STARTS: Partial<Record<Tutorial["step"], string[]>> = {
  offer: ["offered"],
  vision: ["app_made"],
  repository: ["vision_kept"],
  ask: ["app_running", "dropped"],
  look: ["live"],
  dark: ["looked", "live"],
  stopped: ["stopped"],
  leave: ["resumed", "left_stopped"],
  end: ["shown_around"],
};

/** What the guide asks the person now; null while the tutorial waits for something else. */
export function questionOf(t: Tutorial): OpenQuestion | null {
  if (t.status !== "active" || t.busy) return null;
  const index = t.moments.findLastIndex((m) => STARTS[t.step]?.includes(m.kind));
  // A step that only waits has no question of its own, so a problem in it is no line of the past.
  const id = index < 0 ? `${t.id}:waits:${t.step}` : questionId(tutorialMomentId(t.id, index));
  if (t.problem) {
    const question = problemQuestion(t, t.problem);
    if (!question) return null;
    return { ...withWaysOut(question, t), id: `${id}~${t.problem.kind}:${t.problem.detail ?? ""}` };
  }
  const question = stepQuestion(t);
  return question && { ...question, id: `${id}${about(t)}` };
}

/** Other agents, a changed vision, another repository or an app that was stopped is another question. */
function about(t: Tutorial): string {
  if (t.step === "offer")
    return `~${JSON.stringify([t.offer.crew?.builder, t.offer.crew?.reviewer])}`;
  if (t.step === "vision") return `~${t.goals.length}`;
  if (t.step === "repository") return `~${JSON.stringify(t.connected ?? t.proposal)}`;
  if ((t.step === "ask" || t.step === "look") && t.appStopped) return "~stopped";
  return "";
}

function stepQuestion(t: Tutorial): GuideQuestion | null {
  switch (t.step) {
    case "offer":
      return offerQuestion(t);
    case "vision":
      return visionQuestion(t);
    case "repository":
      if (t.connected) return withWaysOut(connectedQuestion(t.connected), t);
      return placeQuestion(t);
    case "ask": {
      const app = t.appStopped ? "stopped" : t.appUrl ? "running" : "starting";
      return askQuestion(
        app,
        t.moments.some((m) => m.kind === "dropped"),
      );
    }
    case "look":
      return lookQuestion(t);
    case "dark":
      return darkQuestion(t);
    case "stopped":
      return stoppedQuestion(t.moments.findLast((m) => m.kind === "stopped")?.others ?? []);
    case "leave":
      return leaveQuestion();
    case "end":
      return endQuestion(t);
    default:
      return null;
  }
}

/** With a fresh start and the way out beside its own options, each once. */
function withWaysOut(question: GuideQuestion, t: Tutorial): GuideQuestion {
  const out = waysOut(t);
  const own = question.options.filter((o) => !out.some((w) => w.id === o.id));
  return { ...question, options: [...own, ...out] };
}

/** What is wrong, then why, in the words of whoever refused. */
function because(text: string, detail: string | null): string {
  const why = withoutBidi(detail ?? "");
  return why ? `${text} ${/[.!?]$/.test(why) ? why : `${why}.`}` : text;
}

const again = (label = "Check again", primary = true): GuideOption => ({
  id: "check",
  label,
  primary,
  act: { do: "answer", answer: { do: "check" } },
});

const FIX_LABELS = {
  install: "Install it",
  login: "Sign in",
  upgrade: "Update it",
  configure: "Set it up",
};

/** The one way on from something missing here: fix it beside the conversation, then look again. */
function toFix({ fix }: TutorialProblem, label?: string): GuideOption[] {
  if (!fix || (!fix.command && !fix.url)) return [again()];
  const page = !fix.command && fix.url ? { url: fix.url } : ("fix" as const);
  return [
    {
      id: "fix",
      label: label ?? FIX_LABELS[fix.kind],
      primary: true,
      act: { do: "open", what: page },
    },
    again("Check again", false),
  ];
}

/** Where stopping it was the lesson, leaving it stopped is as good an answer. */
const orLeaveIt = (t: Tutorial): GuideOption[] => (t.step === "stopped" ? [leaveStopped] : []);

/** What stands in the way, plainly, with one way on. The ways out come after it. */
function problemQuestion(t: Tutorial, p: TutorialProblem): GuideQuestion | null {
  const { detail } = p;
  switch (p.kind) {
    case "agent":
      return {
        text: because(
          "No coding agent is ready on this computer yet, and the factory needs one to build with.",
          detail,
        ),
        options: toFix(p),
      };
    case "node":
      return {
        text: because(
          "The app needs Node.js to run on this computer, and it isn't there yet.",
          detail,
        ),
        options: toFix(p, "Get Node.js"),
      };
    case "browser":
      return {
        text: because(
          "Agents show their work with screenshots, and for those they need Chrome or Edge on this computer.",
          detail,
        ),
        options: toFix(p),
      };
    case "github":
      return {
        text: "You aren't signed in to GitHub yet. You sign in with GitHub's own tool, in your browser. CodeDen stores no password and no token. You can also keep the app on this computer, and connect GitHub later.",
        options: [
          ...toFix(p, p.fix?.kind === "login" ? "Sign in to GitHub" : undefined),
          ...(t.step === "repository" ? [keepHere] : []),
        ],
      };
    case "git_identity":
      return {
        text: [
          "Git doesn't know who you are yet, and every change carries a name. Set yours in a terminal, then check again.",
          [
            'git config --global user.name "Your name"',
            'git config --global user.email "you@example.com"',
          ].join("\n"),
        ].join("\n\n"),
        options: [again()],
      };
    case "all_stopped":
      return {
        text: because(
          "Every factory here is stopped by the switch in Settings, so this one couldn't run either.",
          detail,
        ),
        options: [
          {
            id: "settings",
            label: "Open Settings",
            primary: true,
            act: { do: "open", what: "settings" },
          },
          again("Check again", false),
          ...orLeaveIt(t),
        ],
      };
    case "setup":
      return setupQuestion(t, detail);
    case "app":
      return {
        text: because("The app doesn't start on this computer.", detail),
        options: [again("Try again")],
      };
    case "app_stopped":
      return {
        text: `You stopped the app. Start it again ${t.step === "change" ? "to see your change in it" : "and we carry on"}.`,
        options: [startApp(true)],
      };
    case "app_behind":
      return {
        text: because(
          "Your change is merged, but the app here still runs the version before it. It looks for the new one every 30 seconds.",
          detail,
        ),
        options: [again("Look now")],
      };
    case "own_settings":
      return settingsQuestion(t);
    case "issue":
      return {
        text: because(
          isKeptHere(t) ? "I couldn't file your change." : "I couldn't put your change on GitHub.",
          detail,
        ),
        options: [again("Try again")],
      };
    case "budget":
      return {
        text: "The factory has used up its budget for today, so it starts nothing new. It goes on by itself tomorrow.",
        options: [
          {
            id: "more",
            label: "Allow as much again today",
            act: { do: "answer", answer: { do: "more_budget" } },
          },
        ],
      };
    case "paused":
      return {
        text: because("The factory paused by itself, because something keeps failing.", detail),
        options: [again("Carry on")],
      };
    case "waiting":
      return {
        text: because(
          "No agent can start right now. It goes on by itself as soon as one can.",
          detail,
        ),
        options: [again()],
      };
    case "retrying":
      return {
        text: because("Something went wrong, and the factory tries again by itself.", detail),
        options: [again()],
      };
    case "stopped":
      return {
        text: "The factory is stopped, so nothing moves. Say go when you want it to carry on.",
        options: [{ id: "resume", label: "Start it again", primary: true, act: { do: "resume" } }],
      };
    case "stopped_elsewhere": {
      const lead = t.step === "stopped" ? STOPPED : "The factory is stopped, so nothing moves.";
      return {
        text: `${lead} It was stopped in the full app, so go doesn't start it. Shall I?`,
        options: [
          {
            id: "start-factory",
            label: LABELS.startAgain,
            primary: true,
            act: { do: "answer", answer: { do: "start_factory" } },
          },
          ...orLeaveIt(t),
        ],
      };
    }
    case "switched_off":
      return {
        text: "The project isn't a factory any more: its mode was changed in the full app.",
        options: [again("Switch it on again")],
      };
    case "work":
      // The Den asks about the work itself, with its own ways on.
      return null;
  }
}

/** Something was refused while it was made. The question it belongs to stays open. */
function setupQuestion(t: Tutorial, detail: string | null): GuideQuestion {
  const question = stepQuestion(t);
  const text = because("That didn't work.", detail);
  // It says no more than that and the question again, which is still the same.
  return question ? { ...question, text } : { text, options: [again("Try again")] };
}
