import {
  RepositoryName,
  type RepositoryProposal,
  type Tutorial,
  type TutorialAnswer,
  TutorialGoal,
  type TutorialLimits,
  unseenMarked,
} from "@codeden/contracts";
import { formatCombo, shortcut } from "@/lib/shortcuts";
import { list, plural } from "../model/words";
import { LABELS } from "./labels";

/** What pressing an answer does. */
export type GuideAct =
  | { do: "answer"; answer: TutorialAnswer }
  /** Opens something beside the question, which stays open. */
  | {
      do: "open";
      what: "app" | "agents" | "fix" | "panel" | "settings" | "full_app" | { url: string };
    }
  /** Starts the factory again, as the Den's own control does. */
  | { do: "resume" }
  /** Ends the tutorial, then says this to the orchestrator as the person's own words. */
  | { do: "hand_over"; answer: TutorialAnswer; say: string };

export interface GuideOption {
  id: string;
  label: string;
  hint?: string;
  primary?: boolean;
  act: GuideAct;
}

export interface GuideQuestion {
  /** All of it, exactly what is agreed to included: nothing that matters is left to a tooltip. */
  text: string;
  options: GuideOption[];
  /** What the person's own words mean here, or why they don't fit. */
  write?: (text: string) => TutorialAnswer | { problem: string };
}

const answer = (
  id: string,
  label: string,
  given: TutorialAnswer,
  more: Pick<GuideOption, "hint" | "primary"> = {},
): GuideOption => ({ id, label, act: { do: "answer", answer: given }, ...more });

const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const tokens = (n: number) =>
  n >= 1_000_000 ? `${Math.round(n / 100_000) / 10} million tokens` : `${n} tokens`;

/** The settings as the project has them now, and before it has any, the ones of the offer. */
export const settingsOf = ({ limits, offer }: Tutorial): TutorialLimits =>
  limits ?? { usd: offer.dailyBudgetUsd, tokens: offer.dailyTokens, autoMerge: true };

/** "$5 or 10 million tokens": whichever is reached first, by any agent, with a price or without. */
export function budgetOf(limits: Pick<TutorialLimits, "usd" | "tokens">): string {
  const parts = [
    ...(limits.usd !== null ? [usd(limits.usd)] : []),
    ...(limits.tokens !== null ? [tokens(limits.tokens)] : []),
  ];
  return parts.join(" or ") || "its budget";
}

const offered = ({ offer }: Tutorial) =>
  budgetOf({ usd: offer.dailyBudgetUsd, tokens: offer.dailyTokens });

/** They have set something for this project themselves: whose settings count is theirs to say. */
export function settingsQuestion(t: Tutorial): GuideQuestion {
  const own = settingsOf(t);
  const merges = own.autoMerge
    ? "what passes review merges by itself"
    : "you merge what it builds yourself";
  return {
    text: `This project has settings of your own: ${budgetOf(own)} a day, and ${merges}. Keep them, or use the ones I offered: ${offered(t)} a day, and what passes review merges by itself?`,
    options: [
      answer(
        "keep-settings",
        LABELS.keepSettings,
        { do: "settings", choice: "keep" },
        { primary: true },
      ),
      answer("offered-settings", LABELS.offeredSettings, { do: "settings", choice: "offered" }),
    ],
  };
}

/** The end of a path, which is enough to find it: "codeden-projects\\little-list". */
export const placeOf = (path: string) => path.match(/[^\\/]+[\\/][^\\/]+$/)?.[0] ?? path;

/** Who builds and who checks, as the settings are now. */
function crewLine({ offer: { crew, agents } }: Tutorial): string {
  if (!crew) {
    const who = agents.length > 0 ? list(agents) : "Your own coding agent";
    return `${who} ${agents.length > 1 ? "improve it" : "improves it"}`;
  }
  const { builder, reviewer } = crew;
  return reviewer && reviewer !== builder
    ? `${builder} builds the changes and ${reviewer} checks them`
    : `${builder} builds the changes and checks them in a session of its own`;
}

/** Exactly what the yes is to, before anything exists, in as few words as say it. */
export function offerQuestion(t: Tutorial): GuideQuestion {
  const { offer } = t;
  const { unpriced } = offer;
  // Only said to someone it is about.
  const counted =
    unpriced.length > 0
      ? `${list(unpriced)} ${unpriced.length > 1 ? "have no known price, so only their" : "has no known price, so only its"} tokens count. `
      : "";
  return {
    text: [
      "Shall we build your first factory? A factory is an app with coding agents behind it: you ask for a change, and they plan it, build it and check it.",
      `Ours is a small to-do app on this computer, in ${placeOf(offer.folder)}. If you like, it also gets a private repository on your GitHub, and I ask you about that first. ${crewLine(t)}, and what passes review merges by itself. After ${offered(t)} in a day it starts nothing new; finishing what is under way can cost up to about ${usd(offer.overUsd)} more. ${counted}It takes about ${offer.minutes} to ${offer.minutesUpTo} minutes. Nothing exists until you say yes.`,
    ].join("\n\n"),
    options: [
      answer("agree", LABELS.agree, { do: "agree" }, { primary: true }),
      { id: "agents", label: "Choose the agents", act: { do: "open", what: "agents" } },
      answer("decline", LABELS.decline, { do: "decline" }),
    ],
  };
}

export function visionQuestion({ goals }: Tutorial): GuideQuestion {
  return {
    text: [
      "Every factory works towards a vision: a few goals that say where its app should go. These are the goals of your to-do app:",
      goals.map((goal) => `• ${unseenMarked(goal)}`).join("\n"),
      // Beside the answers, where it is read on a small screen too.
      "Does that look good? If you like, type a goal of your own to add it.",
    ].join("\n\n"),
    options: [answer("keep", LABELS.keepVision, { do: "keep_vision" }, { primary: true })],
    write: (text) => {
      const goal = TutorialGoal.safeParse(text);
      return goal.success
        ? { do: "add_goal", goal: goal.data }
        : { problem: "One short line works best, such as: I can see what I did yesterday." };
    },
  };
}

/** GitHub is worth having, and nothing here waits for it. */
const WHERE = [
  "Now, where shall your app be kept? What you ask for becomes an issue, and what the agents build becomes a pull request. Both can be on GitHub, or only on this computer.",
  "I recommend GitHub: you have a copy off this computer, the whole history in one place, and others can join in. You don't need it, though, and you can connect it later.",
];

/** The app stays here, with everything about it. As good an answer as GitHub, wherever that is one. */
export const keepHere = answer("keep-here", LABELS.keepHere, { do: "keep_local" });

/** The choice itself, while it can't be said yet what GitHub would get, such as signed out. */
export const whereQuestion = (): GuideQuestion => ({
  text: [...WHERE, "Which would you like?"].join("\n\n"),
  options: [answer("github", LABELS.onGithub, { do: "propose" }, { primary: true }), keepHere],
});

/** The choice with the exact repository, for the person's yes to exactly that. */
export function repositoryQuestion(p: RepositoryProposal): GuideQuestion {
  const repository = `${p.owner}/${p.name}`;
  const isPrivate = p.visibility === "private";
  const other = isPrivate ? "public" : "private";
  return {
    text: [
      ...WHERE,
      `Shall I create the ${p.visibility} GitHub repository ${repository} and push the app to it: ${plural(p.commits, "commit")} on ${p.branch}, ${plural(p.files, "file")}? ${isPrivate ? "Only you and people you invite can see it." : "Anyone on the internet can see the code, its history and its issues."} For another name, type it.`,
    ].join("\n\n"),
    options: [
      answer(
        "create",
        LABELS.create(p.visibility, repository),
        { do: "create_repository", proposal: p },
        { primary: true },
      ),
      keepHere,
      answer("visibility", `Make it ${other}`, { do: "propose", visibility: other }),
    ],
    write: (text) => {
      const name = RepositoryName.safeParse(text.trim().replace(/\s+/g, "-"));
      return name.success
        ? { do: "propose", name: name.data }
        : { problem: "A repository's name has letters, digits, hyphens, underscores and dots." };
    },
  };
}

/** Where the app is kept: with the repository it would get, once that is known. */
export const placeQuestion = ({ proposal }: Tutorial): GuideQuestion =>
  proposal ? repositoryQuestion(proposal) : whereQuestion();

/** Whether the person keeps the app on this computer, by their last word on it. */
export const isKeptHere = ({ moments }: Tutorial): boolean =>
  moments.findLast(({ kind }) => kind === "kept_local" || kind.startsWith("repository_"))?.kind ===
  "kept_local";

/** It is on GitHub already, connected in the full app: nothing is created, so this is asked. */
export function connectedQuestion({ repository }: { repository: string }): GuideQuestion {
  return {
    text: `The app is on GitHub already, as ${repository}. Shall the factory work there, and merge what passes review?`,
    options: [
      answer(
        "use",
        LABELS.use(repository),
        { do: "use_repository", repository },
        { primary: true },
      ),
    ],
  };
}

const IDEAS = ["Make it green", "Call it Groceries", "Show how many are left"];

const ASK = {
  running:
    "Your app is running. Open it and have a look around. Then come back and tell me one small thing to change, in your own words.",
  starting: "Tell me one small thing to change in your app, in your own words.",
  stopped:
    "You stopped the app. Start it to have a look, or tell me one small thing to change, in your own words.",
};

/** `again`: something was asked for before, and wasn't built. */
export function askQuestion(app: keyof typeof ASK, again = false): GuideQuestion {
  return {
    text: again ? "What else would you like to change?" : ASK[app],
    options: [
      app === "stopped"
        ? startApp()
        : { id: "app", label: "Open the app", act: { do: "open", what: "app" } },
      ...IDEAS.map((idea, i) => answer(`idea-${i}`, idea, { do: "ask", text: idea })),
    ],
    write: (text) => {
      const said = text.trim();
      // Whatever is said here becomes work, so a question to the guide mustn't.
      return said.length < 4 || said.endsWith("?")
        ? { problem: "Tell me what to change, such as: make the title blue." }
        : { do: "ask", text: said };
    },
  };
}

/** The app stays stopped until the person starts it again. */
export const startApp = (primary = false): GuideOption =>
  answer("start-app", LABELS.startApp, { do: "start_app" }, primary ? { primary } : {});

/** Whatever went wrong, nobody is stuck with it: a fresh start once there is something, or out. */
export function waysOut(t: Tutorial): GuideOption[] {
  const over = answer("tutorial-over", LABELS.startOver, { do: "start_over" });
  const begun = t.projectId !== null || t.problem?.kind === "setup";
  return [...(begun ? [over] : []), answer("tutorial-leave", LABELS.leave, { do: "leave" })];
}

/** Their change is in the app: time to see it, before anything else is explained. */
export function lookQuestion({ appStopped }: Tutorial): GuideQuestion {
  return {
    text: "Your change is live. That was one whole round: you asked, and agents planned, built and checked it. Open the app and see how it turned out.",
    options: [
      appStopped
        ? startApp(true)
        : { id: "app", label: "Open the app", primary: true, act: { do: "open", what: "app" } },
      answer("looked", LABELS.looked, { do: "looked" }),
    ],
  };
}

/** What the other kind of factory does more, and where it is switched. They do it themselves. */
export function darkQuestion(t: Tutorial): GuideQuestion {
  const { autoMerge } = settingsOf(t);
  const merges = autoMerge
    ? "what passes review still merges by itself"
    : "you still merge what it builds yourself";
  return {
    text: [
      "So far, nothing happened unless you asked for it: that is a software factory. The other kind also finds work by itself. Shall we make yours a dark factory?",
      `The budget stays ${budgetOf(settingsOf(t))} a day, and ${merges}. To switch, open the settings behind the cog, choose Dark factory and confirm.`,
    ].join("\n\n"),
    options: [
      {
        id: "panel",
        label: "Open the settings",
        primary: true,
        act: { do: "open", what: "panel" },
      },
      answer("dark", LABELS.goDark, { do: "go_dark" }),
      answer("skip", LABELS.skipDark, { do: "skip_dark" }),
    ],
  };
}

export function stopLine({ others }: Tutorial): string {
  const all = others.length > 0 ? " It stops every factory in the Den, your own ones too." : "";
  return `One more thing to know: how to stop it all. This switch does it. It stays out of sight until you move the mouse to an edge of the screen, or tap an empty spot.${all} Press it now, or just type stop.`;
}

export const leaveStopped = answer("leave", LABELS.leaveStopped, { do: "leave_stopped" });

export const STOPPED =
  "That is all it takes. Its agents have stopped, and it spends nothing while it is stopped.";

/** The Den's stop, which "go" takes back. Their own factories, stopped along with it, are named. */
export function stoppedQuestion(others: readonly string[]): GuideQuestion {
  const along = others.length > 0;
  return {
    text: `${STOPPED} Your app stays as it is. ${along ? `You stopped ${list([...others])} too. Say go to start them all again.` : "Say go to start it again."}`,
    options: [
      {
        id: "resume",
        label: along ? LABELS.startAllAgain : LABELS.startAgain,
        primary: true,
        act: { do: "resume" },
      },
      ...(along
        ? [
            answer("leave-this", LABELS.leaveOnlyThis, { do: "leave_stopped", startOthers: true }),
            answer("leave", LABELS.leaveAll, { do: "leave_stopped" }),
          ]
        : [leaveStopped]),
    ],
  };
}

export function leaveQuestion(): GuideQuestion {
  const back = formatCombo(shortcut("den").combo);
  return {
    text: `That was the Den: you ask, watch and decide here. Behind it is the full app, with every agent's session, the code, the board and all the settings. You get there with Open full app, behind the cog. ${back} takes you there and back. Would you like to take a look?`,
    options: [
      answer("got-it", LABELS.gotIt, { do: "shown_around" }, { primary: true }),
      { id: "look", label: "Take a look", act: { do: "open", what: "full_app" } },
    ],
  };
}

/** Whether it is a dark factory by now: the last word on it counts. */
const isDark = ({ moments }: Tutorial) =>
  moments.findLast((m) => m.kind === "dark_on" || m.kind === "dark_off")?.kind === "dark_on";

/** What it cost, as far as that is known: a subscription's work has no bill of its own. */
function costLine({ usd: spent, billing }: NonNullable<Tutorial["cost"]>): string {
  if (spent < 0.005) return "";
  const amount = usd(Math.round(spent * 100) / 100);
  if (billing === "api") return ` It cost ${amount}.`;
  const covered = billing === "subscription" ? ", covered by your subscription" : "";
  return ` It took about ${amount} of work at API prices${covered}.`;
}

export function endQuestion(t: Tutorial): GuideQuestion {
  const { cost } = t;
  const made = t.moments.findLast(
    (m) => m.kind === "repository_created" || m.kind === "repository_connected",
  );
  const dark = isDark(t);
  const yours =
    made && "url" in made
      ? ` ${made.url.replace(/^https:\/\//, "")} stays yours, whatever you choose.`
      : isKeptHere(t)
        ? ` The app stays yours, in ${placeOf(t.offer.folder)}, whatever you choose.`
        : "";
  return {
    text: `That's the whole tour. You have a factory that builds what you ask for${dark ? " and finds work by itself" : ""}, and you know how to stop it.${cost ? costLine(cost) : ""}${yours} What shall happen to it now?`,
    options: [
      answer(
        "keep",
        LABELS.finish.keep,
        { do: "finish", choice: "keep" },
        {
          hint: dark
            ? `It goes on improving the app, on a budget of ${budgetOf(settingsOf(t))} a day`
            : "It waits for what you ask next",
        },
      ),
      answer("stop", LABELS.finish.stop, { do: "finish", choice: "stop" }),
      answer(
        "remove",
        LABELS.finish.remove,
        { do: "finish", choice: "remove" },
        {
          hint: isKeptHere(t)
            ? "The folder isn't touched"
            : "The folder and the repository aren't touched",
        },
      ),
      {
        id: "real",
        label: LABELS.finish.real,
        hint: "With the orchestrator, step by step",
        act: {
          do: "hand_over",
          answer: { do: "finish", choice: "real" },
          say: "I'd like a factory for one of my own projects. Help me choose one and set it up.",
        },
      },
    ],
  };
}
