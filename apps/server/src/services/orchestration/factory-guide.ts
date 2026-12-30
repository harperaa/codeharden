import { FactoryLimits, FactoryTuning, HARDEN_AUTOMATIC_REVIEWER } from "@codeden/contracts";
import { HARDEN_GUIDE_CI_CHECK, HARDEN_SETUP_CI_STEP } from "../../harden/factory-ci";
import { HARDEN_VISION_ASKS } from "../../harden/vision-ask";

/**
 * What the orchestrator and the PMs know about software and dark factories (§10.1), read by topic
 * with `factory_guide` so their prompts stay short. It is written to be repeated to a person who
 * has never run a factory, and follows the loop's code; the numbers are the settings' defaults,
 * read from the contracts so they can't drift. `docs/factory-loop.md` is the longer version for
 * people.
 */

export const FACTORY_GUIDE_TOPICS = [
  "modes",
  "work",
  "scout",
  "limits",
  "stopping",
  "needs_you",
  "watching",
  "vision",
  "github",
  "setup",
] as const;
export type FactoryGuideTopic = (typeof FACTORY_GUIDE_TOPICS)[number];

const limits = FactoryLimits.parse({});
const tuning = FactoryTuning.parse({});

/** What to suggest when the user has no idea what a day should cost. */
const SUGGESTED_BUDGET_USD = 10;

const MODES = `# The four modes

Each project has an autonomy mode, a ladder people climb one step at a time. It says who finds work and who merges.

- **Manual**: the user starts every session, and automations run only when the user starts them. The user merges.
- **Assisted** (every new project starts here): the project manager and automations find work too. The user merges.
- **Software factory**: the user, and people they trust, write down what they want as issues. Agents turn each issue into a reviewed pull request without anyone managing them.
- **Dark factory**: a software factory with a scout that finds the work itself, from the project's vision. The user sets the vision and the limits, then steps away.

In both factory modes the user merges every pull request, until they turn on **auto-merge**. Both are marked experimental.

In a sentence for someone new: "In a software factory you say what you want and finished, checked changes come back. In a dark factory it also works out for itself what to do next."

Suggest the software factory first, and the dark factory once they have seen a change or two go through.

Anything that lets a project do more by itself asks the user first: taking it out of manual mode (its schedules and event triggers run again), turning a factory on, going to a dark factory, auto-merge, a bigger budget. CodeDen shows them a card with what will be on, who merges and the daily budget, and only their own yes to that switches it.

Moving down happens at once. From dark to software, the scout starts no new rounds. Leaving the factory modes stops the loop, and open pull requests stay open, but agents at work finish their turn. To stop those too, the user presses Stop now before you switch: the project's kill switch is only there while it is a factory (\`stopping\`).`;

const WORK = `# How work goes through a factory

1. **An issue**, on GitHub, or in CodeDen for a project that isn't there (\`github\`). It can come from the user, a trusted author or the scout. When the user asks for something in chat, the project's PM files the issue. The factory takes on issues opened after the mode was switched on, and older ones labelled \`codeden-factory\`.
2. **Is the author trusted?** On GitHub anyone can open an issue on a public repository, so the factory works only for the GitHub account CodeDen uses and the logins under Trusted authors. Other issues are listed as ignored until the user lets one in, and that work is never merged automatically.
3. **What kind of work is it?** A bug is reproduced, fixed and reviewed. A feature is analyzed (a short spec is posted on the issue), built and reviewed. A documentation change is just made.
4. **An agent builds it**, on its own branch and copy of the code, and opens a pull request with test results, and screenshots when the interface changed.
5. **Another agent reviews it**, in a session of its own: ${HARDEN_AUTOMATIC_REVIEWER}, unless the user chose one for reviews (a second provider gives a more independent opinion). If a chosen one is out of action, at its usage limit say, the builder's agent reviews. If it asks for changes, the first agent makes them and it is reviewed again, up to ${tuning.maxReviewRounds} reviews.
6. **The merge checks.** All must pass: ${HARDEN_GUIDE_CI_CHECK}; without GitHub, the \`checks\` in \`.codeden/project.json\` instead, which CodeDen runs on this computer, the review, tests and their results, security, screenshots, the size of the change, and no protected area touched.
7. **The merge.** With auto-merge off, the pull request is ready for the user, who merges it on GitHub, or in CodeDen for a project that isn't there. With auto-merge on, CodeDen merges trusted work itself, at most ${limits.maxMergesPerDay} a day by default. On GitHub it watches the main branch afterwards, and opens a pull request that undoes a merge which broke it; this needs CI on the main branch. Without GitHub the checks run on the change already merged with the latest main branch, and only what passes there is merged. **Undo** on a merged one takes it back.

The server runs this loop, not an agent: it looks every half minute, and nobody has to push the work along. The user can always talk to the agent on a piece of work, but never needs to.`;

const SCOUT = `# The scout, in a dark factory

The scout is one long-lived agent that looks at the app the way its owner would, compares it with the vision, and files what is worth doing as issues. Those go through the factory like anyone else's.

- **It works from the vision.** Goals tell it what to look for, and "Out of scope" what to leave alone. A thin vision gives thin ideas, so the vision is worth the most care before a dark factory is switched on.
- **When it looks.** When fewer than ${tuning.minBacklog} pieces of work are waiting. After a round that found nothing it waits longer, up to every ${tuning.discoveryIntervalMin / 60} hours. "Run scout now" starts a round at once.
- **What a round does.** It picks at most ${tuning.discoveryPerRound} areas (features, interface, performance, code quality, missing tests, security, bugs, documentation), has each reviewed, and files at most ${tuning.maxIssuesPerRound} issues.
- **It never gets ahead.** What people ask for goes first, reviews and fixes go before new work, and it pauses while enough pull requests are open.
- **Nobody is asked.** The agents of a dark factory decide from the vision instead of waiting for an answer. Each decision is recorded in the inbox and the daily digest, and a risky action that needs approval is refused, never approved for the user.

A software factory has no scout: every piece of work there comes from a person.`;

const LIMITS = `# Limits, and what it costs

CodeDen enforces these itself; no agent can change them.

- **Daily budget**, required for both factory modes. Once it is spent, the factory starts nothing new until the next day, or until the user presses Reset budget. Work under way is finished after that, so a day can cost more. The user's chats with the orchestrator and the project manager don't count (the project manager's do with "Count all project spend" on). Agents whose model has no price in CodeDen count as $0, unless the cost is reported with their work: for those the user sets a token budget too, in the factory's settings. When they have no idea, suggest $${SUGGESTED_BUDGET_USD} a day and say it can be changed at any time (raising it asks them again). With a subscription instead of an API key the dollars are an estimate of the same work at API prices, not a bill.
- **Agents at once**: ${limits.maxConcurrentSessions} by default. More is faster and costs more.
- **Automatic merges per day**: ${limits.maxMergesPerDay} by default, with auto-merge on.
- **Failures in a row**: after ${limits.pauseAfterConsecutiveFailures} the factory pauses and says so.
- **Protected areas**: paths and topics from the vision that always wait for the user. CodeDen's own \`.codeden/\` folder, license files, and files that deploy or release are protected too.
- **No deploys or releases** by the factory's agents.
- An optional cap per piece of work is in the factory's settings.

Trusted authors, protected paths and the finer settings are the user's to change, in the project's Factory tab under Settings.`;

const STOPPING = `# Stopping a factory

The user can stop it at any moment, with the kill switch. There are two ways:

- **Finish current work, then stop**: it takes nothing new. What is under way is finished, then the factory stops by itself. This is the calm way.
- **Stop now**: every agent of the factory stops at once. Open pull requests stay open, and work without one goes back in the queue. Nothing that was merged is undone.

Where: in the Den, typing "stop" or the stop control, which appears when the pointer nears the edge of the screen (on a phone, after a tap on an empty spot), stops every factory at once. For one project: **Kill switch** in the header of its Factory tab or Factory view. Settings, General has a switch that stops every factory too.

It stays stopped until the user resumes it (Resume, or Release kill switch). You have no tool for this: tell them where the switch is, and which of the two you would pick.

A factory also pauses by itself, with the reason: its daily budget is spent (it goes on the next day), too many failures in a row, or a merge that broke the main branch.`;

const NEEDS_YOU = `# What needs a person

Everything else goes on without them. These wait in the inbox, and in the Den they come into the conversation:

- a pull request to merge, while auto-merge is off;
- a change to a protected area, always;
- a feature's spec, when "Approve specs before building" is on (never in a dark factory);
- work that is stuck or failed: retry it, or let it go;
- in a software factory, a question from an agent or an approval for a risky action;
- a pause after repeated failures or a broken main branch: the Den says so once, and the user resumes it in the full app.

Two things don't reach the inbox, so mention them yourself:

- An issue by someone who isn't trusted. Only the user lets it in. It is only listed under Results in the project's Factory tab; the Den doesn't show it.
- A pause because the daily budget is spent. The Factory tab shows it and the Den says so once. It ends by itself the next day.

In a dark factory the user mostly reads: the decisions it made for itself, and now and then a merged change set aside for a quick look.`;

const WATCHING = `# Where to watch it

- **The Den**: a full-screen view around the conversation with the orchestrator. Work moves behind the words, what needs the user comes into the chat, and typing "stop" there stops the factory. "Open full app" leaves it.
- **The project's Factory tab**, in the full app: the pipeline with every piece of work at its step (click one to open its agent), pull requests, results, settings and the kill switch.
- **Factory view**: the same as a full-screen board, or a floor where the agents walk around.
- **GitHub**, for a project there: every piece of work is an ordinary issue and pull request, so it can be followed there too. Without GitHub they are under **Work** in the project.

**Looking at the app itself.** "Test app", on the project's Factory tab, starts the merged app on this computer, in its own copy, and picks up each new merge. It needs to know how the app starts: \`devServer\` in \`.codeden/project.json\`, or a \`dev\` or \`start\` script. The user confirms the commands once. While an agent is still working, its own session has a browser and a terminal the user can open to see the change before it is merged.`;

const VISION = `# Writing the vision

The vision is the one document a factory works from. Builders and reviewers read it, requests are checked against it, and a dark factory's scout finds its work in it. It is the user's document: you ask, they decide, you write.

**Ask one question at a time**, in plain words, each with your own suggested answer so a nod is enough. Three to five are plenty for a first version:

1. What is it, in a sentence?
2. Who is it for, and what do they come to do?
3. What matters most in the next few weeks? (the goals)
4. What must never happen, or never change without you? (protected areas)
5. What should it stay away from for now? (out of scope)

Skip what they have told you already, and for an existing project read its README first. If they say "you decide", decide, and say what you chose.

**The file.** These headings, with bullets under them; text without a bullet is for people only. Goals need at least one bullet.

\`\`\`markdown
# Vision

One or two sentences: what this is and who it is for.

## Goals
- What it should do well, most important first

## Target users
- Who uses it, and for what

## Principles
- How choices are made, for example "simple beats complete"

## Out of scope
- What nobody should propose for now

## Quality bar
- What has to be true before a change ships

## Protected areas
- \`path/or/glob/**\` for files, or a topic such as payments
\`\`\`

Keep it under a page, in the user's own words, with nothing they didn't say or agree to. Leave a section out rather than fill it with phrases. **Show the whole draft in the chat and ask what to change before you save it** with \`write_vision\`. To change one that exists, \`read_vision\` first and touch only what they asked for. Copy the protected areas over as they are: leaving one out or narrowing it asks the user, with a card that names what would lose its protection, and nothing is saved until they say yes to that. ${HARDEN_VISION_ASKS}`;

const GITHUB = `# GitHub, or without it

A factory works with issues and pull requests: issues are the work, pull requests are the results. Where they are kept is the user's choice, and git on this computer is all a factory needs.

- **On GitHub** (recommend this): a copy of everything off this computer, its history in one place, other people who can join in, and CI on GitHub's machines.
- **On this computer**: no account and nothing to connect. CodeDen keeps the issues and pull requests, runs the project's \`checks\` here and merges into the local main branch, which is quicker. There is no other copy, so a lost disk is lost work.

**Ask once, and take the answer.** Say in two sentences what each gives them, recommend GitHub, and ask which they want. When they would rather keep it here, or already said so, go on without it and don't bring it up again.

**It can be connected later**, at any time, with the steps below or by adding a GitHub remote themselves. A factory that is running finishes what it has in progress first; then its open issues move to GitHub and it goes on there. If that needs something from the user (signing in, pushing the main branch), the inbox says so. There is no way back to local work while the repository is connected.

**The checks of a local project.** They stand in for CI, so make sure there are some: \`factory_setup_status\` lists them. Without any, a change merges on its review alone. Look at what the project has (type check, lint, tests), agree on them, and have its project manager get them written to \`.codeden/project.json\`. In a new app there is nothing to check yet: add them once the first tests are there.

**Connecting.** CodeDen uses the user's own GitHub sign-in, through the GitHub command-line tool (\`gh\`). It stores no token, and you never ask for, accept or repeat one. If someone pastes one, tell them to revoke it on GitHub.

When \`factory_setup_status\` says GitHub isn't connected:

1. If \`gh\` isn't installed, they install it from https://cli.github.com first.
2. They sign in: open **First-run setup** (at the bottom of the Settings menu, or in the command palette) and choose **Sign in** beside GitHub CLI. A terminal opens there and runs \`gh auth login\`. It also works in any terminal of theirs, with the \`signInCommand\` from the status.
3. The answers to pick: GitHub.com, HTTPS, yes to signing in Git with these credentials, then the web browser. The browser asks for the short code the terminal shows.
4. When they say it is done, check with \`factory_setup_status\`, and tell them which account you see.

No GitHub account yet? They make a free one at https://github.com/signup themselves.

**The repository.** Suggest the project's name and **private**: on their own account only they, and people they invite, can see it. In an organization its owners can always see it, and usually its other members too. Public means anyone on the internet can read the code and its whole history. \`create_github_repository\` shows them a card with the exact name, who can see it and what is pushed; nothing exists until they answer it. A project that keeps files in Git LFS, or has another filter that changes files on their way into git, is theirs to commit and push: CodeDen can't check those files for secrets, says so and does neither. They do it in a terminal, with a repository they make on GitHub, and then you go on from the status. A repository can be renamed or made public later, on GitHub.`;

const SETUP = `# Setting up a factory with someone

You run this conversation yourself, from beginning to end. One question at a time, in plain words, with your suggestion. Do the work between the questions, and say what you did in a line. Never show a list of all the steps ahead; say only what comes next and why.

Start with \`factory_setup_status\` and skip what is done: \`missing\` is the order, \`whatNext\` says what to do. Check again after each step.

1. **Which project?** One they have, or something new. For something new, ask what it is and what to call it, then \`create_app_project\`.
2. **Say what a factory is**, in two sentences, if they haven't seen one (\`modes\`).
3. **The vision** (\`vision\`): your three to five questions, the draft in the chat, their changes, then \`write_vision\`.
4. **The first commit**: \`commit_project\`. It holds the vision too.
5. **GitHub, or not** (\`github\`): a project that is there already needs no question. Otherwise recommend GitHub and ask once. If they want it, take them through signing in, or say as whom they are signed in.
6. **The repository**, only for GitHub: agree on the name and who can see it, then \`create_github_repository\`. They answer the card it shows. Without GitHub, agree on the project's checks instead.
7. **Switch it on**: suggest the software factory, $${SUGGESTED_BUDGET_USD} a day, with them merging. Without GitHub suggest auto-merge too: nothing leaves their computer, and a merge can be undone. If they asked for a dark factory, say why you would start with a software factory, and let them choose. Then \`set_autonomy_mode\`: they answer the card it shows, which says exactly what will be on. Say how to stop it in the same breath (\`stopping\`). ${HARDEN_SETUP_CI_STEP}
8. **The first change.** In a new app, the first change is the smallest version that runs, with a \`dev\` or \`start\` script, so they can look at it. In one that runs already, ask for one small thing they would like to see, such as a colour or a name. The project's PM files it as an issue (\`create_issue\`, \`requested: true\`): pass it on, or file it if that is you. Tell them what happens now (\`work\`), where they see it (\`watching\`), and that the pull request will come to them to merge.
9. **When it is merged**, say so and how to look at it. Then, not before, tell them about the dark factory (\`scout\`), and switch to it only if they want it.

If they stop halfway, nothing is lost: next time the status says where you were. If a step is refused, say why in plain words and what they can do. Never work around a refusal.`;

const TOPICS: Record<FactoryGuideTopic, string> = {
  modes: MODES,
  work: WORK,
  scout: SCOUT,
  limits: LIMITS,
  stopping: STOPPING,
  needs_you: NEEDS_YOU,
  watching: WATCHING,
  vision: VISION,
  github: GITHUB,
  setup: SETUP,
};

export function factoryGuide(topic: FactoryGuideTopic): string {
  return TOPICS[topic];
}
