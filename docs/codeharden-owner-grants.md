# Owner grants: one yes is enough

Tell the orchestrator or a project manager (PM) to do something, and your yes covers the work to the end. "Fix the export bug and release it" covers the merge, starting the release and any setting that has to change on the way. They work it through, tell you what they changed, and report at the end. They don't come back for a yes to each step.

Approvals that the release itself asks a person for stay yours, such as npm's approval of a publish or the approval of a protected GitHub environment. The manager carries on up to that point and tells you what waits.

**CodeHarden's own repository is stricter about releases.** Once its release workflow is [set up](codeharden-release.md#set-it-up-once), npm no longer asks you to approve each publish there, so that approval is no longer a stop. A published version can't be replaced, so the procedure there asks you to name the release when you want one ("release it"), and the agents to ask you once when you didn't ([Who may start a release](codeharden-release.md#every-time)). That is an instruction to the agents. The app doesn't refuse otherwise: "finish it" or "go ahead" covers a release there as in every project (below).

This is CodeHarden's own feature. The code is in `apps/server/src/harden/owner-grants/`.

## How it works

1. **You write to the orchestrator or a PM.** Your message starts its turn.
2. **It acts at once, or keeps a grant.** In that turn it may change things for you, quoting your words. When the work takes longer than the turn, it records a **grant**: your words, what the work is, which projects it is for and what it covers. You get an inbox message that says so.
3. **It works under the grant.** In later turns (an agent finished, the checks passed) it goes on without asking.
4. **It ends the grant and reports.** A grant also ends when you end it, and at the latest after 14 days (7 unless it asks for another time).

The orchestrator can pass a grant on to the PM of a project it names, whole or in part. The PM can't add to it, and it ends when the orchestrator's does.

**See and end them:** **Settings › General › Owner grants** lists the live ones with your words, what each covers, for which projects and until when. **End** ends one, and with it those passed on from it, from any of your devices. It also ends what your message allowed in a turn that is still running, for that manager and for the PMs it passed the grant to. There is no button to make a grant.

**What a grant limits:** a grant limits what a manager's own tools do. What an agent session may run is decided by its permission level. A session at Full runs most commands without a card, and a command that shows no card is not checked against a grant. Pick the level of your sessions with that in mind.

## What your words give

The server reads your message and works out which covers it gives. A manager can't claim more.

| You write | It gives |
|---|---|
| Any piece of work, in any words: "implement #14", "take care of #12", "fix the export", "review PR 12, and if it is fine merge it" | Merging and approvals |
| A release, or carrying on to the end: "release", "ship", "it needs to be released", "finish", "go ahead", "continue", "do whatever is needed", "work it through", "don't stop until" | Merging, releasing, settings and approvals |
| "Change whatever setting is needed", or a setting by its name | Settings |
| Words **in a message of one line** that name it as the thing to change: "raise the budget to $50", "finish it, budget $50", "deploy it", "change the protected files", "add @sam and @lee to the trusted authors", "give it Full access" | That, with the settings it takes |
| "Change anything I can change" | Everything in the table below |
| A plain "yes" | What the last question of the manager's message asked for. "Yes to all" answers all of its questions |
| A question, or a request to read, explain, outline, discuss, plan or write something down | Nothing |

- **One line only.** A budget, deploys, protected areas, trusted authors, Full access, the factory changes below, and a pull request or author you name for a merge of someone who isn't trusted count only when your whole message is one line. In a message with several lines, no line gives them, the first included, so nothing you paste can. In the one line they don't count after a colon or a dash (-, –, —) either, unless what stands before it is plainly yours, such as "Task:" or "Two things:". Otherwise the manager asks you once, and your plain yes settles it. Merging, releasing, settings and approvals may come from any line that is yours, and a "don't" counts in every line.
- **A plan stays a plan.** A sentence that starts with "outline", "draft", "plan", "document" or "prepare a plan" gives nothing, also after "and": "draft a plan to merge and release it" releases nothing. "Write a plan, then implement it" is work.
- **A part of your product is work, not the thing itself.** "Add a test for the trusted authors list" and "set the price of the pro plan" give merging and approvals, and no trusted author or budget.
- **"Don't" wins.** "Finish it, but don't release" gives no release, wherever in the message it stands. "Merge nothing" and "never release it" are read the same way. It also holds against a grant you gave before, for as long as that turn runs; the manager is told to end the grant. "Ask me before you merge", "release it once I approve" and "I'll merge it myself" are read as a "don't" too.
- **"But don't merge #12" leaves out only #12.** The grant keeps that number.
- **Someone else's text isn't yours.** Text in quotation marks, in code blocks and in lines that start with `>` doesn't count. After words that lead into someone's text ("The issue says:", "Title:", "Comment by Sam:"), or a question or a look at "this", nothing to the end of the message counts. What you wrote before it does. "Do this:" with a list is yours. Text you paste without any of these signs can be read as yours, for work only: it never gives what counts only in a message of one line.
- **Your message is read once.** What it gives and names is kept with the turn and the grant. The quote is kept for showing, with its line breaks, and nothing is worked out from it again.
- **Your words end with the turn they started.** They don't count in a later turn, whatever started it. A recorded grant goes on.
- **When words are missing, the tool refuses** and gives the manager one question that names all of it. If the work can't finish without them, it asks you that once, and your plain yes settles it.

"Can you release it?" is a question and gives nothing. Write "Release it."

## What a grant can cover

| Cover | What it allows |
|---|---|
| Merging pull requests | `merge_pull_request`, and settings that let more be merged |
| Releasing and publishing | Approval cards of agents that release or publish, or that start a release workflow or run it again; also when the card doesn't say which workflow it is (only a number). A card that names CI, CodeQL or another workflow needs approvals only; not npm's own approval or a protected environment's |
| Deploying | Approval cards of agents that deploy, and **Allow deploys** |
| Changing settings | The settings of the projects it names; the app's own only when it is for every project |
| Answering approvals and permission levels | Approval cards and questions of a project's agent sessions, and their permission level below Full |
| Protected areas | Merging a change to protected files, removing a protected path, and saving the vision |
| Raising a budget | Raising, removing or resetting a budget or a price |
| Adding trusted authors | Adding someone whose issues the factory works on |
| Full access | Setting the **Full** permission level |

A grant covers only what it names. For anything else the tool refuses and says what is missing.

## What each change needs

Every change needs **settings**. A change that lets work merge, spend or act more freely needs the cover of that name as well. The values are judged as they will be saved, so taking a value away counts as the default that comes back.

| Change | Also needs |
|---|---|
| Auto-merge on; a factory started, resumed or released from its kill switch with auto-merge on; more merges a day; the `fast` merge policy; Require CI off; reviews off or 0 review rounds; larger change limits; verification off | merging |
| Allow deploys | deploying |
| A protected path removed; the vision | protected areas |
| A budget or price raised, removed, reset or set for the first time; a budget that counts only the factory; more sandboxes; more images | a budget |
| A trusted author added | trusted authors |
| A permission level raised; spec approval off; the audit command; plan mode ended; sessions moved back to this computer; letting an issue in; a decision on a spec, a spot check or a triage | approvals |
| The Full level; an automation switched on that runs at Full | approvals and Full access |
| An automation for every project | a grant for every project (the orchestrator's) |

### Factory changes that show a card

CodeHarden shows you a card, with exactly what will be on, before a manager lets a factory do more by itself or goes on without CI. The card is left out only when a message of yours that is one line, in that turn or behind a live grant, names the change (or your plain yes to a question that does):

| Change | Words that name it |
|---|---|
| A higher mode | "Turn on the software factory", "make it a dark factory", "switch it to assisted" |
| Auto-merge on | "Turn on auto-merge" |
| A higher daily budget | The amount: "raise the budget to $50". More than that shows the card |
| **Require CI** off | "Turn Require CI off" |

"Finish it" names none of these. "If a factory setting needs changing, change it" names auto-merge and **Require CI**, but not a mode or an amount. The change is then made at once and you get a message. `owner_change` follows the same rule, and leaves the mode to `set_autonomy_mode`.

**Switching verification off** works the same way, without a card: your words must name it ("turn verification off"), or leave the settings to the manager. "Release it" waits for verification; it doesn't take it away. Leaving a factory mode ends verification too, so while it is on that needs words that name the mode or verification ("switch it to assisted mode", "turn the factory off"). Otherwise it is refused, and the manager gets the one question to ask you. Verification that is [on by default](codeharden-verification-mode.md#on-by-default) counts the same as one you switched on, and so does a choice that can't be read. Switching it on needs only settings. The Verification record keeps on whose words it was switched.

**The audit command** follows the same rule while verification is on, because its security check goes by it: changing or removing one that is set needs words that name it ("remove the audit command"), or that leave the settings to the manager. Setting a first one needs settings and approvals.

`list_owner_controls` gives the managers the whole list with each action's fields, and what stays with you and why.

## Merging while verification is on

While a project's [verification mode](codeharden-verification-mode.md) is on, by your choice or by default, a manager's merge waits for a passed verification of exactly that head. Your accept of the head on the Verification page counts too. A factory item goes by the factory's own checks and review.

When verification itself couldn't finish, the manager may merge on green CI and an independent review instead. The server reads this from the record; the manager can't declare it:

- It ran past its time limit: the project's `ciPendingMinutes`, 120 minutes unless changed, from the start of the run that is running.
- It ended in an error, also when it was tried again.
- It ended "not verified", or needs a person, only because a reviewer, a provider, GitHub or the CI didn't answer, or there was no sandbox to review an outside pull request in. A manager's merge still needs CI that ran and passed.
- It stopped because the change touches protected areas, and your words cover those. The same goes for a factory item that stopped there. Without your words, the refusal names what is missing and gives the manager one question to ask you.

The review is the one verification or the factory asked for, if it approved that head before the rest broke. Otherwise it is a finished agent session that didn't make the change and whose last message ends with `APPROVED <head>`. For an outside pull request, that session has to run in a sandbox. The manager also gives a reason.

The merge is recorded as an override ("merged unverified") with the reason, the reviewer and your words, and your inbox message says so.

What a manager can't go past, whatever you said:

- **Something that was found**: by the review, a test, CI, the dependency audit or a security check. It is fixed, or you accept the head. It counts for that head until a later run completes that same check and it passes. A later run that is still going, ends early or couldn't judge doesn't clear it.
- **A change over the size limit that nobody allowed.** The manager has it split, or allows it with a reason (`allow_large_pull_request`). Verification then goes on by itself and judges the rest, so the size no longer holds the merge and you aren't asked.
- **A record that can't be used.** The override couldn't be kept, and starting a new record sets the old one aside, so that is yours.
- **A verification mode that can't be read.** A manager doesn't take it for off: it switches verification on, or you choose.
- **A failed verification of that head**, also after verification was switched off.

## Who asked for a release

When a manager hands a release to an agent session, it records that with `release_for_owner`: the project, the tag and session when they are known, and the grant or your message behind it. Allowing an agent's release card records it too. It starts nothing, and nothing of it goes into the tag or to GitHub.

## What it tells you

Each change is one inbox message, "Done for you: …", with what changed, from what to what, and your words. A message about an allowed card shows the whole command and everything the tool was given. A message about a merge names the branch it went into. Nothing waits on it. A manager can't close these messages; they are yours. Tokens in your words are blacked out before anything is saved.

## What stays as it was

These are refusals. They don't turn into a question to you:

- **Only your own message.** Text from an issue, a comment, a repository, a web page or another agent is never your instruction, and neither is a wake-up or an automation. The server keeps your message as you wrote it and looks for the quoted words in it. It keeps whole sentences, so a "don't" the quote left out is kept and shown.
- **A merge is exact.** The pull request must still be at the head the manager looked at, with no conflict, no requested changes and no draft. Its CI must really have run on that head: every check the project lists, or its default branch requires, has reported and passed. A missing one refuses. CodeHarden's own statuses ("CodeHarden verification", "Sync quarantine") don't count as CI. There is no admin override. An upstream sync keeps its own rule ([Syncing with upstream](codeharden-sync-cooldown.md)).
- **An author you don't trust.** Their change is merged only when your words name the pull request (`#12`) or its author with the `@`, and not to leave it out.
- **No session answers its own card or raises its own level.** That includes the managers': their cards and levels are yours. Agent sessions and automations have none of these tools.
- **A card is allowed once,** never for the whole session, and it is recorded as the PM's answer, not yours. These always wait for you: cards about a secret or a sign-in, an MCP server's form, a branch protection, a protected environment, an admin override, a sync or its approval label, a repository variable, who can reach or see the repository, and a card too long to show whole.
- **A release's own approvals.** Approving a publish on npm and approving a run that waits on a protected GitHub environment are done by you, on those sites. No words and no grant stand in for them. A project whose workflow npm trusts to publish has no such approval on npm: there your words for the release are the last stop.
- **Nothing is thrown away.** A manager can archive a session or delete a sandbox, but not force it while work isn't committed or pushed.
- **No credentials.** API keys, passwords, tokens, sign-ins, network access and paired devices can't be read or changed this way. Neither can agent config files, skills, hooks or MCP servers. Starting a preview or making a public link stays with you too.
- **Unrestricted is a person's.** No words and no grant let a manager set it, for a session, a project or the app. A project that has a level of its own isn't put back on the app's default either, since that may be Unrestricted: the manager names a level. Lowering an Unrestricted session or project is fine.
- **This computer only.** What only the computer running CodeHarden may change can be changed under your words only when you wrote them on that computer, and didn't edit them in the queue afterwards.

## Known limits

- The server reads words, not meaning. When it can't tell, it gives nothing. It can still take a sentence for more than you meant, which is why the message about a grant shows your words and the covers side by side.
- Put your own instruction before anything you paste. After a label it doesn't know, such as a name and a colon, the server takes the rest for someone else's. A sentence of more than 2,000 characters gives nothing.
- An approval card is judged by its own text. A script's name can hide what it does, so the message always quotes the command. A command that runs a workflow again gives only a number, so which workflow it is comes from what the agent wrote on the card.
- A message you send into a running turn doesn't count for that turn. After a restart in the middle of a turn, only recorded grants count until the next turn starts.
- An answer to a question card gives a grant only when it starts a turn of its own.
- That a review was independent is judged by who made the change, not by how well it was read.
- A release a person starts themselves has no record of who asked. A release recorded without its tag is matched to the next tag within a day.
- In a project that lists no checks and whose default branch requires none, a merge needs the same finished checks twice, a minute apart.

## For developers

| Part | Where |
|---|---|
| Contracts and events (`owner.grant.created`, `owner.grant.ended`, `owner.release.started`) | `packages/contracts/src/harden-owner-grants.ts` |
| Who may do what: every check | `grants.ts` (`OwnerGrants.authorize`) |
| The words of a turn, and when they end | `owner-turns.ts` |
| What words give | `word-covers.ts`, with the one word list in `word-list.ts`; the text it reads `owner-text.ts`, the quote that is kept `owner-words.ts` |
| What words name (a mode, an amount, a pull request), read once and kept as `named` | `named-words.ts` |
| Which messages are the owner's, and from which computer | `owner-input.ts`, called by the three routes a person's message comes through |
| What can be changed, and what is left out and why | `controls-*.ts`, `controls-excluded.ts` |
| What a change needs on top | `control-rules.ts`; for cards `card-rules.ts` |
| Factory changes that show a card unless they are named | `named-changes.ts`; `factory-asks.ts` for `set_autonomy_mode` and `choose_missing_ci` |
| The CI gate of a merge | `merge-ci.ts`, over `apps/server/src/harden/ci-checks.ts` |
| Verification before a merge, and the override | `apps/server/src/harden/verification/merge-gate.ts` (what the record says), `merge-verified.ts` (the review and the reason) |
| Who asked for a release | `releases.ts`; read it with `GET /api/harden/owner-grants/releases?projectId=` or `ownerReleasesOf`, and match a tag with `releaseAskedBy` (contracts) |
| On whose words a fact was made | `acted.ts`; `through` on the record's `override.recorded` and `mode.changed` |
| The tools | `tools-*.ts` and `releases.ts`, for the roles `orchestrator` and `pm` only |
| What the managers are told | `prompt.ts` |

An instruction counts by default, so a new verb rarely needs an entry. Change the words only in `word-list.ts`, with cases in `apps/server/test/harden-owner-words.test.ts`: what must give a cover and what must not.

A change goes through the page's own route (`api-bridge.ts`), so its validation and its this-computer rule apply as they do in the browser. `apps/server/test/harden-owner-controls.test.ts` compares the two lists with every route of the app that changes something: **a new route fails that test until it is a control or is left out with a reason.** Leave it out when it handles a credential, runs a command a person confirms, or opens the app to others.
