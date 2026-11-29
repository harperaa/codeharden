# Sandboxes

A session can run somewhere other than this computer: in a **Docker** container, or in a **cloud sandbox** (Vercel Sandbox today). There it works in its own copy of the repository, cloned from GitHub, with the agent CLI, the runner, the terminal, the files panel, checkpoints, the browser panel and the dev preview all inside the sandbox. Your computer keeps the conversation, the transcript and every setting; the sandbox does the work.

Why you'd use one: the agent's commands run on a machine that isn't yours, with a network that is restricted by default, and you can run more sessions than your computer can hold. What it costs: the provider bills compute while a sandbox runs, a stopped one keeps its disk, and a few things don't come along (see [What doesn't come along](#what-doesnt-come-along)).

The design behind it, with every fact about the providers and the decisions made, is [codeharden-cloud-sandboxes.md](codeharden-cloud-sandboxes.md).

## Set up Vercel Sandbox

Everything is on **Settings › Sandboxes**. Credentials are kept in your system's keychain; nothing secret is shown back, and only this computer can set them.

1. In your Vercel account, make a **project of its own** for CodeHarden's sandboxes: the bill is then easy to read.
2. Make an **access token** (vercel.com/account/tokens), scoped to the team that owns that project, with an expiry.
3. On **Settings › Sandboxes › Vercel Sandbox**, enter the **Access token**, the **Team ID** (Team › Settings › General, starts with `team_`) and the **Project ID** (Project › Settings › General, starts with `prj_`).
4. **Test connection.** It lists nothing and makes no sandbox; it reads your plan when the token may (Hobby runs last at most 45 minutes, Pro and Enterprise 24 hours).
5. Turn the backend **On**. It is off until you do: it bills your account.
6. **Prepare** the runner image. The first session would do it anyway; it takes a minute or two and is done once per region and version.

Region, size, how many may run at once, the run cap, the idle and waiting stops, the network and the spending cap are on the same page. Another device sees all of it and can make it stricter (lower a cap, stop a sandbox), but only this computer can loosen it.

**Docker** needs nothing but Docker running; it has fixed limits and no network restriction.

## Sign in the agents

An agent that needs a sign-in needs one stored for sandboxes: **Settings › Sandboxes › Provider sign-in for sandboxes**. Nothing is copied from your own CLI logins.

- **Claude Code**: your subscription token by default (**Make one…** opens a terminal that runs `claude setup-token`; you approve in the browser and paste the token into **Set…**), or an Anthropic API key. The token's age is shown, with a reminder before it expires.
- **Codex, OpenCode, Cursor, Gemini CLI**: their API keys.
- **Test** runs the CLI's own version and status in a throwaway sandbox (no model call) and removes it.
- **Key delivery** (Vercel): **Over the link** puts the key in the sandbox runner's memory, given only to that agent's processes. **At the provider's proxy** keeps it out of the sandbox altogether: the sandbox holds a placeholder that Vercel's proxy swaps for the key on the way to the provider's API, so the key is stored in the sandbox's network policy at Vercel instead. Offered for the keys a live check confirmed (Claude Code's, Codex's and OpenCode's API keys); a subscription token always goes over the link.

The GitHub token is never in a Vercel sandbox: each clone, fetch and push gets a one-off placeholder that Vercel's proxy swaps for the token for that one operation. Pushes from any sandbox go only to the session's own branch, never the default branch, never forced.

## Choose where a session runs

The **Runs on** picker at the bottom of the chat, beside the model and permission pickers:

- **In a new session** it chooses where that session starts. Each place is listed; one that can't be used now is disabled with the reason and a link to fix it (a backend off or not set up, an agent with no sign-in for sandboxes, a project not on GitHub, the spending cap reached). A place at its concurrency cap is still selectable: the session waits until one stops.
- **In a running session** it shows where it runs, its run's time left and its cost so far. **Where new sessions start** changes the project's default for the next sessions (factory and automation sessions follow it too); this session stays where it is.
- **Continue on …** moves this session's work to another place: see [Continue on another place](#continue-on-another-place).
- The orchestrator's and the PMs' chats always run on this computer.

Your personal agent settings (user memory, skills, MCP servers in your home folder) don't come along to a sandbox; the repository's own (`AGENTS.md`, `.claude/`) do.

## Stops, wakes and cost

- **Idle and waiting stops.** A cloud sandbox stops after 5 minutes without a turn, a terminal, a viewer or a dev preview, and after 5 minutes waiting on you (an unanswered question or approval). Its disk is kept. The next message, an answer, a new terminal or the files panel wakes it in a few seconds; an answer to a question goes to the agent with the wake, an approval is asked again. A running turn is never stopped for either.
- **Run caps.** A run is extended while the session works, up to the provider's cap; near it the sandbox is rolled over (stopped and resumed) between turns. A turn still running at the cap is cut off and continues after the resume.
- **Cost** is estimated from what the provider reports (active CPU, memory, data transfer, creations, snapshot storage) and a dated price table, booked per run and per day. The Usage page has a **Compute** section; budgets and the factory's limits count it.
- **The spending cap** is per backend and per calendar month ($20 by default). From 80% the page warns; at the cap no new sandbox starts, no new turn or dev preview starts, idle sandboxes stop, and a running turn finishes. A session's timeline is warned once a run costs more than the hourly figure you set ($0.50 by default).
- **Delete** of a sandbox (on the page, or by archiving its session) keeps one whose clone holds work that exists nowhere else, unless you choose **Delete anyway**.

## Dev previews and public links

A session in a sandbox runs its dev preview there; the link opens in the session's **Browser** panel, whose browser runs in the sandbox ([dev-preview.md, In a sandbox](dev-preview.md#in-a-sandbox)).

To open it in your own browser or on your phone, make it a **public link** ([dev-preview.md, A public link](dev-preview.md#a-public-link)). In short: off until you allow it per backend on this computer; made on this computer only, for sessions you started; behind a token gate in the sandbox, because the provider's address has no access control of its own; shown once; revoked with **Revoke link**, a new link, the preview's or the sandbox's stop, or a restart; it never keeps a sandbox running.

## Continue on another place

A running session can carry on somewhere else: **Runs on › Continue this session on …**, then the place.

1. **Checked first.** Everything the new start needs (the place, the agent's sign-in there, the spending and concurrency caps) is checked before anything changes. If any refuses, nothing happens and the reason is shown.
2. **Committed.** If the session has uncommitted changes, you're asked: **Commit as wip: and continue**, or cancel. Nothing is dropped.
3. **Pushed.** The session's branch is pushed (from a sandbox through the same rule as every push there).
4. **A new session** starts on the target from that branch, on a branch of its own, with a brief of this one as its first message: what was asked, what is done, what is open.
5. **This session becomes read-only**, with a link to the new one in its picker. Its sandbox is released as an archive releases one.

It isn't a true move: the agent's own conversation doesn't come along, only the brief and the code; open terminals, the browser tab and the dev preview are lost. If the push or the new start fails, this session stays as it was (a `wip:` commit already made is kept). A session with a running turn waits for it to finish (or interrupt it). The orchestrator and PM chats can't be handed over, and a project that isn't on GitHub can only stay on this computer.

## What doesn't come along

- Your personal agent settings (memory, skills, MCP servers in your home folder) and any tool installed only on your computer.
- Subscription logins copied from your own CLIs (Codex's `auth.json`): use API keys or Claude's subscription token for sandboxes.
- Local-only projects (no GitHub remote): sandboxes clone from GitHub.
- Forking a session (a new session on the branch, **Continue on …**, is the substitute).
- Offline work, and Windows-native projects (sandboxes are Linux).

## What sandboxes don't protect against

Also on the page, under the same heading.

- **The restricted network narrows where connections go, not what leaves.** The allowed hosts take uploads (a push or a gist with any GitHub token the agent is handed, a package publish, a provider's API with any key), and matching is by the TLS server name.
- **The GitHub token during a git operation.** On Docker it is in the push's git process while it runs; on Vercel the sandbox holds only a placeholder, which works for that repository's git requests while the operation's rule is live (seconds). Protect your default branch on GitHub: it is the real boundary.
- **Anyone with access to the provider's team or project** can run commands in these sandboxes, read the code and what the runner holds, and spend the team's credit. Use a project of its own and a team-scoped token with an expiry.
- **Keys over the link** are readable by the agent in its own sandbox, as on your computer; a key at the proxy isn't.
- **A public link** shows the preview to whoever opens it first, until revoked; until then the link is a secret in whatever you sent it through.
- **A turn that never ends at the spending cap** keeps its sandbox until its run's current expiry.
