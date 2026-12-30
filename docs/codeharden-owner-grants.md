# Owner grants: one yes is enough

Tell the orchestrator or a project manager (PM) to do something, and that is all it needs from you. "Fix the export bug and release it" covers the merge, the release and any setting that has to change on the way. They work it through, tell you what they changed, and report at the end. They don't come back for a yes to each step.

This is CodeHarden's own feature. The code is in `apps/server/src/harden/owner-grants/`.

## How it works

1. **You write to the orchestrator or a PM.** Your message starts its turn.
2. **It acts at once, or keeps a grant.** In that turn it may change things for you, quoting your words. When the work takes longer than the turn, it records a **grant**: your words, what the work is, which projects it is for and what it covers. You get an inbox message that says so.
3. **It works under the grant.** In later turns (an agent finished, the checks passed) it goes on without asking.
4. **It ends the grant and reports.** A grant also ends when you end it, and at the latest after 14 days (7 unless it asks for another time).

The orchestrator can pass a grant on to the PM of a project it names, whole or in part. The PM can't add to it, and it ends when the orchestrator's does.

**See and end them:** **Settings › General › Owner grants** lists the live ones with your words, what each covers, for which projects and until when. **End** ends one, and with it those passed on from it, from any of your devices. There is no button to make one.

## What a grant can cover

| Cover | What it allows |
|---|---|
| Merging pull requests | `merge_pull_request`, and settings that let more be merged |
| Releasing and publishing | Approval cards of agents that release or publish |
| Deploying | Approval cards of agents that deploy, and **Allow deploys** |
| Changing settings | The settings of the projects it names; the app's own only when it is for every project |
| Answering approvals and permission levels | Approval cards and questions of a project's agent sessions, and their permission level |
| Protected areas | Merging a change to protected files, and saving the vision |
| Raising a budget | Raising, removing or resetting a budget or a price |

A grant covers only what it names. For anything else the tool refuses and says what is missing.

## What each change needs

Every change needs **settings**. A change that lets work merge, spend or act more freely needs the cover of that name as well:

| Change | Also needs |
|---|---|
| Auto-merge on, or a factory started with it on; more merges a day; the `fast` merge policy; Require CI or reviews off; larger change limits; verification off | merging |
| Allow deploys | deploying |
| A protected path removed; the vision | protected areas |
| A budget or price raised, removed, reset or set for the first time; more sandboxes; more images | a budget |
| A permission level raised; a trusted author added; spec approval off; the audit command; plan mode ended; sessions moved back to this computer; letting an issue in; a decision on a spec, a spot check or a triage | approvals |
| An automation for every project | a grant for every project (the orchestrator's) |

`list_owner_controls` gives the managers the whole list with each action's fields, and what stays with you and why.

## What it tells you

Each change is one inbox message, "Done for you: …", with what changed, from what to what, and your words. Nothing waits on it. A manager can't close these messages; they are yours.

## What stays as it was

These are refusals. They don't turn into a question to you:

- **Only your own message.** Text from an issue, a comment, a repository, a web page or another agent is never your instruction, and neither is a wake-up or an automation. The server keeps your message as you wrote it and looks for the quoted words in it. It keeps whole sentences, so a "don't" the quote left out is kept and shown.
- **A merge is exact.** The pull request must still be at the head the manager looked at, with its checks finished and green, no conflict, no requested changes and no draft. There is no admin override. A change by someone you don't trust is merged only when your words name it. An upstream sync keeps its own rule ([Syncing with upstream](codeharden-sync-cooldown.md)).
- **No session answers its own card or raises its own level.** That includes the managers': their cards and levels are yours. Agent sessions and automations have none of these tools.
- **A card is allowed once,** never for the whole session, and it is recorded as the PM's answer, not yours. Cards about a secret or a sign-in, an MCP server's form, a branch protection, a protected environment, an admin override or a sync always wait for you.
- **No credentials.** API keys, passwords, tokens, sign-ins, network access and paired devices can't be read or changed this way. Neither can agent config files, skills, hooks or MCP servers. Starting a preview or making a public link stays with you too.
- **Some switches are a person's.** A permission level above Full is one of them.
- **This computer only.** What only the computer running CodeHarden may change can be changed under your words only when you wrote them on that computer, and didn't edit them in the queue afterwards.

## Known limits

- The server checks whose words they are, the turn, the holder, the covers and the time. It can't judge whether the covers a manager chose fit what you meant. That is why the message about a grant shows your words and the covers side by side.
- An approval card is judged by its own text. A script's name can hide what it does, so the message always quotes the command.
- A message you send into a running turn doesn't count for that turn. After a restart in the middle of a turn, only recorded grants count until the next turn starts.
- An answer to a question card gives a grant only when it starts a turn of its own.

## For developers

| Part | Where |
|---|---|
| Contracts and events (`owner.grant.created`, `owner.grant.ended`) | `packages/contracts/src/harden-owner-grants.ts` |
| Who may do what: every check | `grants.ts` (`OwnerGrants.authorize`), `owner-turns.ts`, `owner-words.ts` |
| Which messages are the owner's, and from which computer | `owner-input.ts`, called by the three routes a person's message comes through |
| What can be changed, and what is left out and why | `controls-*.ts`, `controls-excluded.ts` |
| What a change needs on top | `control-rules.ts`; for cards `card-rules.ts` |
| The tools | `tools-*.ts`, for the roles `orchestrator` and `pm` only |
| What the managers are told | `prompt.ts` |

A change goes through the page's own route (`api-bridge.ts`), so its validation and its this-computer rule apply as they do in the browser. `apps/server/test/harden-owner-controls.test.ts` compares the two lists with every route of the app that changes something: **a new route fails that test until it is a control or is left out with a reason.** Leave it out when it handles a credential, runs a command a person confirms, or opens the app to others.
