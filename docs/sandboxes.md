# Sandboxes

A session can run somewhere other than this computer: in a **Docker** container, or in a **cloud sandbox** (Vercel Sandbox today). There it works in its own copy of the repository, cloned from GitHub, with the agent CLI, the runner, the terminal, the files panel, checkpoints, the browser panel and the dev preview all inside the sandbox. Your computer keeps the conversation, the transcript and every setting; the sandbox does the work.

Why you'd use one: the agent's commands run on a machine that isn't yours, with a network that is restricted by default, and you can run more sessions than your computer can hold. What it costs: the provider bills compute while a sandbox runs, a stopped one keeps its disk, and a few things don't come along (see [What doesn't come along](#what-doesnt-come-along)). Read [What sandboxes don't protect against](#what-sandboxes-dont-protect-against) before you trust one with a repository that matters.

The design behind it, with every fact about the providers and the decisions made, is [codeharden-cloud-sandboxes.md](codeharden-cloud-sandboxes.md).

## Set up Vercel Sandbox

Everything is on **Settings › Sandboxes**. Credentials are kept in your system's keychain; nothing secret is shown back, and only this computer can set them.

1. In your Vercel account, make a **project of its own** for CodeHarden's sandboxes: the bill is then easy to read, and the token's reach is easy to judge.
2. Make an **access token** (vercel.com/account/tokens), scoped to the team that owns that project, with an expiry.
3. On **Settings › Sandboxes › Vercel Sandbox**, enter the **Access token**, the **Team ID** (Team › Settings › General, starts with `team_`) and the **Project ID** (Project › Settings › General, starts with `prj_`).
4. **Test connection.** It lists nothing and makes no sandbox; it reads your plan when the token may (Hobby runs last at most 45 minutes, Pro and Enterprise 24 hours).
5. Turn the backend **On**. It is off until you do: it bills your account.
6. **Prepare** the runner image. The first session would do it anyway; it takes a minute or two and is done once per region and version.
7. **Protect the repository on GitHub** before its sessions run in sandboxes: a ruleset on every branch (allowing updates only on the branches sessions push to) and one on every tag, or at the least branch protection on the default branch. The project's page shows what GitHub reports for the default branch, the other branches and the tags (**Settings › Sandboxes** warns about the default branch). See [the GitHub token in a sandbox](#the-github-token-in-a-sandbox) for why.

Region, size, how many may run at once, the run cap, the idle and waiting stops, the network, the spending cap and the public link lifetime are on the same page. Another device sees all of it and can make it stricter (lower a cap, stop a sandbox), but only this computer can loosen it.

**Docker** needs nothing but Docker running; it has fixed limits and no network restriction.

## Sign in the agents

An agent that needs a sign-in needs one stored for sandboxes: **Settings › Sandboxes › Provider sign-in for sandboxes**. Nothing is copied from your own CLI logins.

- **Claude Code**: your subscription token by default (**Make one…** opens a terminal that runs `claude setup-token`; you approve in the browser and paste the token into **Set…**), or an Anthropic API key. The token's age is shown, with a reminder before it expires.
- **Codex, OpenCode, Cursor, Gemini CLI**: their API keys.
- **Test** runs the CLI's own version and status in a throwaway sandbox (no model call) and removes it.
- **Key delivery** (Vercel): **Over the link** puts the key in the sandbox runner's memory, given only to that agent's processes. **At the provider's proxy** keeps it out of the sandbox altogether: the sandbox holds a placeholder that Vercel's proxy swaps for the key on the way to the provider's API, so the key is stored in the sandbox's network policy at Vercel instead. An agent there can't read the key, but it can still use it: any request from the sandbox to that provider's API gets the key while the sandbox exists. Offered for the keys a live check confirmed (Claude Code's, Codex's and OpenCode's API keys); a subscription token always goes over the link. For Anthropic's API the check confirmed that requests go through the proxy; the swap itself is confirmed on your first real turn, and the page shows when.

## The GitHub token in a sandbox

The GitHub token is never in a Vercel sandbox: each clone, fetch and push gets a one-off placeholder that Vercel's proxy swaps for the token while that operation runs. What that rule limits, and what it doesn't:

- **It limits** the token to **one repository** (the project's), to **git's own endpoints** there (`info/refs`, and `git-upload-pack` or, for a push, `git-receive-pack`), and to **the duration of the operation**: for a push, from just before the push starts until it ends, at most its window (20 seconds plus about a second per 512 KB to send, 5 minutes at most).
- **It does not limit which branches or tags a push updates.** Those are in the request's body, which the proxy can't see. The app's own rule pushes only the session's branch, never forced, but an agent that reads the placeholder from the push's git process can, while the push runs, update any branch or tag GitHub doesn't protect. The agent can also start a push itself, by opening a pull request.
- **What the app does about it.** Before every push from a sandbox it reads the repository's branches and tags with its own GitHub sign-in (never through the sandbox), and again once the rule is off. If anything but the session's own branch appeared, moved or disappeared in between, you get a **Security notice** in the Inbox and in the session's timeline naming the refs, and the session is **held**: no message or answer starts a turn in it until you resolve or dismiss the notice. If someone else (you, CI, a bot) pushed in that minute, dismiss it.
- **What stops it**: GitHub's rulesets. Protect every branch and every tag (at the least the default branch), and allow updates only on the branches sessions push to (`codeden/…`).
- **On Docker** the token itself is in the push's git process while it runs; the same protection applies.

## Choose where a session runs

The **Runs on** picker at the bottom of the chat, beside the model and permission pickers:

- **In a new session** it chooses where that session starts. Each place is listed; one that can't be used now is disabled with the reason and a link to fix it (a backend off or not set up, an agent with no sign-in for sandboxes, a project not on GitHub, the spending cap reached). A place at its concurrency cap is still selectable: the session waits until one stops.
- **In a running session** it shows where it runs, its run's time left and its cost so far. **Where new sessions start** changes the project's default for the next sessions (factory and automation sessions follow it too); this session stays where it is.
- **Continue on …** moves this session's work to another place: see [Continue on another place](#continue-on-another-place).
- The orchestrator's and the PMs' chats always run on this computer.

Your personal agent settings (user memory, skills, MCP servers in your home folder) don't come along to a sandbox; the repository's own (`AGENTS.md`, `.claude/`) do.

## Stops, wakes and cost

- **Idle and waiting stops.** A cloud sandbox stops after 5 minutes without a turn, a terminal, a viewer or a dev preview in use (a request through its public link, or the browser panel open), and after 5 minutes waiting on you (an unanswered question or approval). Its disk is kept. The next message, an answer, a new terminal or the files panel wakes it in a few seconds; an answer to a question goes to the agent with the wake, an approval is asked again. A running turn is never stopped for either.
- **Run caps.** A run is extended while the session works, up to the provider's cap; near it the sandbox is rolled over (stopped and resumed) between turns. A turn still running at the cap is cut off and continues after the resume.
- **A sandbox that must stop.** When a credential rule at the proxy (or a public link's port) can't be confirmed removed, the sandbox is stopped. If the stop fails too (the provider's API down), it is tried again every minute until the provider confirms it; meanwhile nothing is linked to it, woken or sent through it, and **Settings › Sandboxes** shows it as **Must stop** with the reason.
- **Cost** is estimated from what the provider reports (active CPU, memory, data transfer, creations, snapshot storage) and a dated price table, booked per run and per day. Snapshot storage is one row per sandbox per day, at the most it held that day. The Usage page has a **Compute** section; budgets and the factory's limits count it.
- **The spending cap** is per backend and per calendar month ($20 by default). From 80% the page warns; at the cap no new sandbox starts, no new turn or dev preview starts, idle sandboxes stop, and a running turn finishes. A session's timeline is warned once a run costs more than the hourly figure you set ($0.50 by default).
- **Delete** of a sandbox (on the page, or by archiving its session) keeps one whose clone holds work that exists nowhere else, unless you choose **Delete anyway**.
- **Which sandboxes are this install's.** A sandbox counts as this install's only when the app's own list of the sandboxes it made names it (a label alone is a tag anyone with the provider's project can set). If that list can't be read, every sandbox carrying this install's label is treated as its own (counted, stopped when no session uses it, never deleted without asking) until each is known again, and the page says so.

## Dev previews and public links

A session in a sandbox runs its dev preview there; the link opens in the session's **Browser** panel, whose browser runs in the sandbox ([dev-preview.md, In a sandbox](dev-preview.md#in-a-sandbox)).

To open it in your own browser or on your phone, make it a **public link** ([dev-preview.md, A public link](dev-preview.md#a-public-link)). In short: off until you allow it per backend on this computer; made on this computer only, for sessions you started; behind a token gate in the sandbox, because the provider's address has no access control of its own; shown once; it lives at most the backend's link lifetime (60 minutes by default) and is revoked with **Revoke link**, a new link, the preview's or the sandbox's stop, a restart, and at once when public links are switched off, the backend is turned off or its credential is removed. The link doesn't keep the sandbox running: only requests through it do, so an unused preview stops with the idle stop.

## Continue on another place

A running session can carry on somewhere else: **Runs on › Continue this session on …**, then the place.

1. **Checked first.** Everything the new start needs (the place, the agent's sign-in there, the spending and concurrency caps) is checked before anything changes or wakes. If any check refuses, nothing happens and the reason is shown.
2. **You choose what is committed.** If the session has uncommitted changes, every one is listed, grouped (modified, added, deleted, renamed, untracked). Files that look like credentials (`.env`, private keys, `*.pem`, `id_*`, known credential files) are left out unless you tick each one. The `wip:` commit holds exactly the ticked files, and the repository's commit hooks don't run for it. Files you leave out stay uncommitted in this session's workspace, which is then kept. If the files change while the dialog is open, they are listed again. If the session's sandbox was stopped, the dialog says first that it will be started for a moment to read them (a short paid run).
3. **Pushed.** The session's branch is pushed (from a sandbox through the same rule as every push there).
4. **A new session** starts on the target from that branch, on a branch of its own. Its first message is a brief of this one (what was asked, what is done, what is open), quoted as input data written by the previous session's agent, not as instructions. When a session moves from a sandbox to this computer, the dialog and the brief both say that the code and the text come from an agent that worked in the sandbox.
5. **This session becomes read-only:** no message, answer, terminal, keystroke, commit, push, discard, dev preview or browser action, and its agent's tools stop working; a link in its picker leads to the new one. Its sandbox is released as an archive releases one. From the start of the handoff to its end, the session takes no message or answer from any device. If the app restarts in the middle, the handoff is completed when the new session runs, or rolled back when it doesn't, so the two are never live together.

It isn't a true move: the agent's own conversation doesn't come along, only the brief and the code; open terminals, the browser tab and the dev preview are lost. If the push or the new start fails, this session stays as it was (a `wip:` commit already made is kept). A session with a running turn waits for it to finish (or interrupt it). The orchestrator and PM chats can't be handed over, and a project that isn't on GitHub can only stay on this computer.

## What doesn't come along

- Your personal agent settings (memory, skills, MCP servers in your home folder) and any tool installed only on your computer.
- Subscription logins copied from your own CLIs (Codex's `auth.json`): use API keys or Claude's subscription token for sandboxes.
- Local-only projects (no GitHub remote): sandboxes clone from GitHub.
- Forking a session (a new session on the branch, **Continue on …**, is the substitute).
- Offline work, and Windows-native projects (sandboxes are Linux).

## What sandboxes don't protect against

Also on the page, under the same heading.

- **Data can still leave through the hosts a restricted network allows.** It stops connections to other hosts, not what is sent to the allowed ones: GitHub takes a push or a gist with any token an agent is handed, the package registries take a publish, and a provider's API takes any key. Matching is by the name in the connection's handshake, so a site behind the same front as an allowed host may be reachable.
- **While a push runs, the GitHub token works for any branch or tag of the repository.** The proxy can't see which refs a push updates, and the agent can start a push itself. The app checks the refs before and after and holds the session with a security notice; rulesets on every branch and tag are what stop it ([the GitHub token in a sandbox](#the-github-token-in-a-sandbox)).
- **A key at the proxy can't be read, but it can be used** for any request to that provider's API while the sandbox exists. It is stored in the sandbox's network policy at Vercel until the sandbox is deleted or delivery goes back over the link; anyone with your team's access is trusted with it, and a sandbox whose session is gone keeps its stored rule until it is deleted.
- **Where the proxy sends a request isn't verified.** Whether Vercel's proxy checks the provider's certificate and the name the sandbox asked for, or forwards to an address the sandbox chose, hasn't been checked. If it forwards without checking, a key or token it adds could reach someone else ([Checking a new backend yourself](#checking-a-new-backend-yourself) tests it).
- **A removed rule is checked from inside the sandbox**, where an agent with root could fake the answer. What really ends a rule is the write itself and a stop: a git operation's rule never outlives the sandbox's run, every new link writes the whole policy again, and a sandbox whose rule can't be confirmed removed is stopped (and stopped again until its provider confirms it).
- **Anyone with access to the provider's team or project** can run commands in these sandboxes, read the code and what the runner holds (a key sent over the link, a token during a git operation), and spend the team's credit. Use a project of its own and a team-scoped token with an expiry.
- **A public link is an inbound door into the sandbox.** The agent runs as the same user as the gate and can serve anything on its port. Whoever opens the link first gets in (a chat app's link preview counts) and sees what the dev server shows a browser on the sandbox itself. The link's close is confirmed by the provider's routes, not by trying the address. Until it is opened, the link is a secret in whatever you sent it through.
- **Continue on … moves an agent's work across places.** Moving from a sandbox to this computer brings code and text an isolated agent wrote: the brief is quoted as the previous session's text, but its branch is checked out here and the project's setup runs on it. Any signed-in device can start a handoff: a `wip:` commit of the files it confirms, a push of the session's branch and a paid sandbox start, within the caps.
- **The runner image installs some tools at their latest version.** Its runner packages and the agent CLIs are pinned (the CLIs from a lockfile with integrity hashes), but the base image, the OS packages, Google Chrome and the runner bundle's own runtime dependencies follow their sources when the image is prepared (the design lists why).
- **Keys over the link** are readable by the agent in its own sandbox, as on your computer; a key at the proxy isn't (but see above).
- **A turn that never ends at the spending cap** keeps its sandbox until its run's current expiry.

## Checking a new backend yourself

What the tests can't show, because only a live account can. Use a throwaway repository with rulesets on, a test team or project at the provider, and keys you can revoke afterwards.

- [ ] **The push window.** With a push's rule live, from inside the sandbox, push with the placeholder to another branch and create a tag of the same repository. Expect it to succeed where no ruleset stops it; check that the app's security notice names both refs and holds the session, and that a ruleset on all branches and tags makes both pushes fail.
- [ ] **Where the proxy sends requests.** While a rule is live, `curl --resolve github.com:443:<a server of yours>` and `curl --resolve api.openai.com:443:<a server of yours>` with the placeholder. Your server must see no request carrying a real credential. Note whether the proxy checks the upstream certificate.
- [ ] **The swap on a real turn.** Claude Code with a real API key at the proxy: a turn succeeds (the page then shows when the swap was seen), and the key is in neither the sandbox's environment, its files nor `/proc`.
- [ ] **Delivery back over the link.** Switch a running sandbox's key delivery back to **Over the link**: a `GET /v1/models` with the old placeholder from the sandbox gets 401 within seconds.
- [ ] **A rule doesn't survive a stop.** Lay a rule, stop the sandbox and resume it: the old placeholder gets GitHub's 401 in the new run.
- [ ] **The provider's API failing mid-operation.** Revoke the Vercel token during an operation: see what the sandbox shows, that it is listed as **Must stop**, and that it stops once a valid token is back.
- [ ] **A public link.** 401 without the cookie; the `?t=` token gone from the address after the redirect; hot reload's WebSocket works (and sends the preview's own `Origin`); after **Revoke link** the address stops answering (an HTTP request, not just the provider's routes list); a stop and a resume don't bring it back. Note the remote address the gate sees: if every connection comes from the proxy, the per-address connection cap acts as a total cap.
- [ ] **Switching links off.** Switch **Allow public preview links** off with a link open, and watch the address stop answering.
- [ ] **An unused link.** A sandbox with a public link and no other activity for 10 minutes stops by the idle stop; one whose link is used doesn't.
- [ ] **The provider's edge.** Whether it logs request URLs (the one-time token is in the first one), and its request-size and connection limits.
- [ ] **A handoff with a credential file.** Continue a session from a sandbox to this computer and back with an untracked `.env`: it is listed, left out unless ticked, and absent from what lands on GitHub.
- [ ] **Snapshots per day.** Count the distinct snapshot ids the provider lists per sandbox over a day of 5-minute stops, and compare with the Compute section's storage rows (one per sandbox per day).
