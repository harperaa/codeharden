# CodeHarden releases

## 2027.0102.1313 — 2027-01-02 13:13

### codeharden
- Session transcript jumps while a running turn shows Thinking and tool rows (#302)
- PM cannot pass a chat attachment to an agent session (#301)
- Factory page: make the Secure Foundation setup card collapsible and dismissable (#294)

## 2027.0102.0628 — 2027-01-02 06:28

### codeharden
- Manager must hand owner requests to an agent, and policy denials must show the real reason (#298)
- Factory waits for "CodeHarden verification" as if it were CI, so items end as "CI has not finished" (#296)
- Cursor sessions on a listed model (such as "auto") fail to start with "Invalid params"; only the default model works (#297)
- chore(deps): update ws to 8.23.4 and js-yaml to 4.3.3 (#290)
- Find in session: Ctrl/Cmd+F searches the whole open conversation, not just what is on screen (#289)
- feat: list all of a session's subagents in Session details (#288)
- feat: copy a skill to another agent or scope (#287)

## 2026.1230.1940 — 2026-12-30 19:40

### upstream (leonvanzyl/codeden)
- chore(release): 0.18.0
- feat(den): a room for each project, and signs that work goes on (#814)
- chore(release): 0.17.2
- fix(den): give a new project a page of its own, and let replies be read (#811)
- chore(release): 0.17.1
- fix(den): open everything in the Den instead of the full app (#810)
- chore(release): 0.17.0
- feat(den): switch between factories, start new ones, and show documents as blocks (#806)
- ci: build releases in parallel, publish last, and cut the tests to the core (#805)
- test(server): hold a change's checks open instead of racing them (#802)
- chore(release): 0.16.0
- feat(factory): run factories without GitHub (#801)

### codeharden
- feat: one yes is enough: owner grants for the orchestrator and the PMs (#270)
- test(web): expect the current requirement and sidebar labels in the end-to-end specs (#282)
- feat(providers): read the words after an ssh destination as the other computer's (#283)
- feat: verification on by default, and releases, nightly runs, syncs and every check on its page (#272)
- feat: ask at Full only about high-confidence issues, and refuse sign-ins (#277)
- fix(server): approvals, merges and checks of projects without GitHub (#279)
- feat(server): allow a pull request over the size limit, asking the project manager first (#276)
- fix(server): tell the session or the PM about a conflict, and resolve items about older heads (#274)
- test(server): answer the image test's requests with a switch
- fix(server): name a merge conflict as why CI didn't run on a pull request (#273)
- feat: take upstream's Unrestricted level (#696) and the rest of #665 (#263)
- fix(server): start a handed-over review again once a provider can work (#271)
- feat(server): wake a session when its pull request's checks finish (#269)
- fix(desktop): keep Mac apps to their own architecture and don't start the Intel one on Apple silicon (#268)
- feat(web): list the project manager first under each project in the sidebar (#266)
- fix(server): keep approval cards open and deliver late answers (#267)
- fix(server): resolve inbox items that have nothing left to ask (#265)
- fix(server): bound a verification run's wait for a reviewer and say why (#264)
- fix(server): Require CI covers projects on GitHub only (#262)

## 2026.1230.1149 — 2026-12-30 11:49

### upstream (leonvanzyl/codeden)
- chore(release): 0.15.0
- feat: choose who does what, and one agent is enough (#792)
- chore(release): 0.14.1
- feat(den): a guide that shows what it means, and stars that travel in Exposure (#791)
- chore(release): 0.14.0
- feat: the Den, a guided factory setup and a tutorial (#789)
- feat: a clearer, calmer CodeDen, with a better agent browser and factory floor (#788)
- chore(release): 0.13.4
- fix(server): stop failed sessions when they are archived, so agents and tokens don't leak (#761)
- fix(providers): resolve ACP call paths with the policy's platform, so the Unrestricted tests pass on Windows (#762)
- feat: add an Unrestricted permission level that never asks (#696) — not in this release; CodeHarden takes it from the release after 2026.1230.1149 on (docs/harden/UPSTREAM-DEVIATIONS.md)
- feat: configurable attachment limits and streaming file uploads (#729)
- feat(cli): require Node.js 24.5.0 for hybrid post-quantum TLS key exchange (#758)
- chore(release): 0.13.3
- fix: release worktrees with generated ignored files or missing folders (#757)
- fix(web): fit the Add project dialog and folder browser on a phone (#739)
- fix(providers): keep read-only role sessions in Cursor's agent mode (#753)
- fix(server): store runner events that arrive together in one transaction (#668)
- feat(web): offer Photos and Files when attaching on a touch screen (#740)
- feat(projects): create folders from the project picker (#728)

### codeharden
- feat(server,web): ask before agents change the project vision (#257)
- test(server): wait for the storage report instead of a fixed number of turns (#260)
- fix(deps): update parse5 to 8.1.1 and postcss-selector-parser to 7.1.8 (#250)
- feat(server,web): say when a new factory has no CI, and offer the two ways out (#259)
- feat(web): leave the reviewer on Automatic in first-run setup (#258)
- fix(runner): match covered-click failure text in linear time (#256)
- feat(runner,providers): each session's own temp folder; /tmp writes and Docker socket mounts ask (#235) (#238)
- fix(contracts,runner,providers): read long lines in one pass (#253)
- fix(server,runner): make path patterns linear and escape exported link text (#251)
- feat(providers): one-pass patterns for process and model names (prep for #247) (#252)
- fix(providers): read more current-folder path forms where they lead (#237)
- docs: describe the fork's ignored-files rule in DESIGN.md section 9 (#245)
- fix(server): compare the home as the file system does when creating a folder (#246)
- fix(providers): ask at every level around the homes, CLI logins and run-time paths (#244)
- feat(server): guard the factory tutorial and keep the cross-provider automatic reviewer (prep for #247) (#249)
- test(scripts): prepare the drift guard for upstream 0.15's moved and new places (#248)
- fix(providers): ask at every level before gh deletes a repository, release or anything via the API (#239)
- docs: recapture screenshots for today's UI and add the verification and storage images (#233)
- docs(harden): track upstream #696 as an upstream change not taken (#243)
- fix(providers): own worktree is not CodeDen's home; refuse the home at every level (#235) (#236)

## 2026.1218.0858 — 2026-12-18 08:58

### codeharden
- fix(server): reviewers compare exact commits, fetched before they start (#231)
- fix(providers): stop asking about comment text and one-name file targets in the worktree (#228)
- fix(server): verification skips CI checks a path filter keeps off the PR, and settles merged PRs (#229)
- fix(server): never make a start wait for a storage walk, and tell when starts wait (#224) (#226)
- fix(web): don't clear the desktop badge before the snapshot has loaded (#222)
- fix(deps): override ws and semver to patched versions (#221)

## 2026.1217.1755 — 2026-12-17 17:55

### upstream (leonvanzyl/codeden)
- chore(release): 0.13.2
- fix(factory): speed up merges, coordinate overlapping work and show the timeline first (#751)
- chore(release): 0.13.1
- fix(factory): recover old CI waits and give the 3D crew action sounds (#750)
- chore(release): 0.13.0
- feat: keep factories moving, preview merged apps and choose model speed throughout (#748)
- chore(release): 0.12.0
- feat: bring live app previews and task handoffs to the factory (#747)
- chore(release): 0.11.0
- feat: add Antigravity CLI, model speed controls and live browser feedback (#746)
- chore(release): 0.10.0
- feat: add private runner pools, Box sign-in and capacity-aware factory scheduling (#745)
- chore(release): 0.9.0
- feat: harden Box recovery, Codex sign-in and software factory execution (#744)
- chore(release): 0.8.0
- feat: manage workspace recovery, retention and self-hosted runner placement (#743)
- chore(release): 0.7.21
- feat(web): refresh the CodeDen workspace, sessions and Factory board (#742)
- feat(providers): check for CLI updates and install them from Settings (#741)
- chore(release): 0.7.20
- feat(web): slide the browser panel open when an agent starts using it (#736)
- feat(voice): run local Whisper on the GPU and give it the project's words (#735)
- chore(release): 0.7.19
- fix: open CodeDen straight away, and select inbox items to dismiss (#734)
- chore(release): 0.7.18
- feat(web): make the factory pipeline diagram responsive (#726)
- feat(web): pick the factory's agents with the session model picker (#725)
- docs: describe CodeDen as provider-agnostic, without naming providers (#724)
- docs: position CodeDen as an agentic coding tool that grows with you (#723)
- chore(release): 0.7.17
- feat: a calmer, clearer CodeDen (README, factory settings, UI, system usage, performance) (#722)
- feat(web): keep follow-up suggestions until each is used or dismissed (#648) (#721)
- chore(release): 0.7.16
- feat(factory): choose the reasoning effort of overridden models (#693) (#719)
- feat: let the user reset the factory's daily budget (#702) (#718)
- fix(providers): set the Codex sandbox and approval policy on every turn (#717)
- fix: end a Codex turn whose thread was lost, so the session can be steered again (#716)
- fix: keep work stopped on purpose out of the factory's Needs you (#656) (#715)
- fix(server): give each factory reviewer a branch of its own (#650) (#714)
- fix(server): keep a builder's open PR when the spend cap stops its build (#686) (#713)
- fix: report mistakes in .codeden/project.json instead of ignoring them (#684) (#712)
- fix(web): say when other sessions run beside an empty factory board (#658) (#711)
- fix(web): match astral Han characters in the dictation separator (#683) (#710)
- fix(providers): show tool calls a model wrote as text as failed calls, not its reply (#705)
- fix(usage): add GPT-6.2 prices and price OpenAI cache writes (#677)
- fix(server): keep GitHub issue sync from dropping late-listed issues and comments (#698)
- feat: let providers be turned off in Settings → Providers (#679)
- fix(web): give Settings a way back (#694) (#709)

### codeharden
- feat: merge order across verified pull requests (phase 4b, part E) (#220)
- feat(server): keep verified pull requests mergeable after a merge (phase 4b, part D) (#218)
- test(scripts): move upstream 0.13's on-arrival drift-guard rows into CALL_SITES and ALLOWED (#219)
- feat(server): verification audit reuse (phase 4b, part C) (#217)
- feat(server): verification local test commands with harden.verify.* and flaky retries (#216)
- feat(server): verification reviewer per change class (reviewByClass) (#215)
- feat: verification phase 6 — lessons and code checks shared across projects (#213)
- feat(web): show the six verification rules as a strip at the top of the Verification page (#210)
- feat(server): verification phase 4b — local test runs, flaky re-run, reviewer per change class, keep verified PRs mergeable, merge order (#212)
- docs: update the verification Roadmap's required-checks row and the sync-cooldown label wording (#211)
- fix(server): harden the usage report's CSV export for spreadsheets (#209)
- test(server): cover usage pricing, budget alerts, the usage report and memory references (#203)
- test(server): cover isTestFile, compaction, the WIP limit, the CI kick and the PM's provider choice (#202)
- test(web): wait on the server, not a loading page, before using a role chat in the queue spec (#199) (#200)
- fix(server): leave a settings file the schema refuses as it is (#197)
- test(scripts): check the call sites the upstream 0.13 sync brings, and list the fork's deviations (#195)
- feat: keep Antigravity CLI off, and ask before a repository's agent config is used (#196)
- feat(server): offer agent CLI updates only once a release is 48 hours public (#192)
- feat(server): cap the text dictation hints scan per message (#194)
- test(server): hold the runner image's agent CLIs to exact releases (#193)
- feat(server): keep the factory's "Require CI" rule through upstream's CI policy (#191)
- feat(server): keep the factory's app preview, and moving the user's checkout, off until turned on (#190)
- fix(server): keep worktree cleanup settings and open PRs' worktrees through upstream's cleanup policy (#189)
- fix(server): keep the fork's sandboxes working with upstream's sandbox service (#185)
- test: keep the fork's tests valid across the upstream 0.13.2 sync (#188)
- feat(server): take more settings and actions from this computer only (#187)
- feat(server): don't offer upstream's Box backend in CodeHarden (#186)
- docs(security): post-quantum plan for CodeHarden's own crypto (#179)
- docs(security): post-quantum git to GitHub over SSH remotes (#181)
- feat(cli): require Node.js 24.5.0 for hybrid post-quantum TLS, and guard the default (#180)
- fix(providers): read-only: refuse more GitHub write forms; ask before login-file reads (#170)
- fix(server): file APIs check the resolved path (#169)
- test(server): keep the killed-server lifecycle test off the real keychain (#182) (#183)
- chore(deps): weekly dependency updates (2026-12-15) (#177)
- fix(server): keep the server up when the sandbox sweep can't read the keychain (#171) (#172)
- test(server): give the killed-server lifecycle test room to start on a busy CI runner (#166) (#167)
- feat: verification learning loop (phase 5) (#165)
- fix(web): put Prod preview on Dev preview's line, and say what each is (#163)
- fix(server): verification lists only CI checks every pull request gets (#164)
- refactor(server): count the page's in-verification pull requests with activeCount
- fix(web): review follow-ups on #162: per-figure tooltips, no zero runs
- feat(web): fold the Verification page's projects, with a summary line and kept choices
- feat(web): count pull requests in verification on the sidebar's Verification row
- fix(verification): answer the review of #160: base, criteria, known diffs and full after restart
- fix(web): put the sidebar's Verification row level with Dashboard
- fix(server): verification 3b review findings
- feat(verification): reuse the review across runs, delta reviews, full run on the final head (phase 4a)
- refactor(server): split the factory intake's rows into their own module
- feat(server): verification phase 3b: the factory's work, process records, fix-forward escapes and the page's remaining headings

## 2026.1210.2030 — 2026-12-10 20:30

### upstream (leonvanzyl/codeden)
- ci: under two minutes: core-only test suite, parallel jobs, sharded tests (#708)
- chore(release): 0.7.15
- fix(server): add an existing clone of the same repository instead of refusing it (#671)
- fix(test): measure the machine once per test run (#670)
- fix(providers): use supported OpenCode reasoning efforts (#690)
- fix(web): draw huge diffs a page at a time so they can't freeze the window (#669)
- fix(factory): show every held issue, and drop a closed PR from the merge checks (#672)
- fix(server): take a new project's default branch from origin, not a stale origin/HEAD (#706)
- fix(server): don't ask to take on an issue whose work is already running (#678)
- feat(web): show when each turn's reply was sent in the transcript (#675)
- test(server): wait for the checks loop's cap again, not a round in between (#681)
- feat: resolve triage decisions when their issue closes, and let the PM resolve stale inbox items (#674)
- fix(server): stop a late-answered send from stalling a session's queue (#676)
- chore(release): 0.7.14
- fix: replace a runner that stops answering, and remove agents' Compose leftovers (#707)
- chore(release): 0.7.13
- feat: make the factory's agent review optional (#701)
- feat: per-project report of the factory's time per step (#700)
- chore(release): 0.7.12
- feat(server): use a VISION.md at the project root as the factory's vision (#692)

### codeharden
- fix(server): review follow-ups on #158: per-project severity reads, round hold ends at listing, closed PR listings
- fix(server): outside-alert follow-ups from #156's review (#157)
- fix(verification): answer the review of the Verification page
- feat(verification): the Verification page under the Dashboard (phase 3a)
- fix(server): verification review follow-ups from #149 (items 5-13 of #153)
- fix(server): verification outside-review follow-ups: carried alerts, one compare per pair, failed-run report, independent alert read
- fix(server): keep verification going past a failed line comparison, guard preflight and alert runs
- fix(server): answer the review of the late-alert run and outside reports
- style(runner): format the leftover-process fixture helper
- test(server): answer project-redetect's remote lookup offline
- test: keep four restored suites off the machine's environment
- test(server): let the recovery sweep's predicate fail its test, keep runner-hub's 120 s
- test(server): no day or zone dependence in two restored suites
- fix(providers): match characters outside the BMP in wildcard classes and ?
- test(server): pin the recovery limit, order spot-check decisions, await the factory's setup
- test(server): make three restored assertions catch what they claim to
- test(runner): keep leftover-process fixture pids clear of the worker's own pid
- test(providers): check the OpenCode command route ships switched off
- test(providers): make the fork's OpenCode commands test independent of file order
- Revert "test(providers): put the OpenCode command switch back after the route's tests"
- test(providers): put the OpenCode command switch back after the route's tests
- fix(providers): keep upstream's reading of wildcard classes with POSIX bracket expressions
- fix(scripts): set a draft's skipped template test job aside in sync-review facts
- fix(providers): refuse other Unicode whitespace in read-only commands for PowerShell and cmd
- fix(server): count a PM report as told only when it was delivered
- fix(providers): tighten read-only handling of backslashes and ! for PowerShell and cmd
- docs: describe reopened alerts, first-read resolved threads and report-once in verification mode
- fix(server): answer CodeRabbit's second round on verification phase 2b
- fix(providers): tighten read-only handling of PowerShell and cmd quoting
- fix(server): answer the outside-tools review findings on verification phase 2b
- fix(providers): read each shell's quotes in the read-only split
- fix(server): list and report late high alerts that start no alert run
- fix(server): record preflight as a run and report late outside findings
- feat(server): verification phase 2b: preflight, outside review tools and the late-alert run
- fix(providers): let read-only sessions run quoted operators every shell reads alike
- test(server): match heldIssues after the 2026-12-10 sync
- Revert "fix(server): read held issues with heldIssues' current signature in its test"
- ci: split CI into parallel jobs with sharded tests, keep CI result
- test: restore the security and data-loss suites upstream #708 deleted
- fix(server): read held issues with heldIssues' current signature in its test
- test(server): call heldIssues with its current four arguments
- fix: adapt the sync to the held-issues API and the inbox resolver ids
- test(server): reach the item budget retry text through the factory, not an export
- test(server): cover outbox holds, GitHub repo change, factory hold, inherited CI and item budget readings
- revert(server): leave the pending-review fix in diff.ts for upstream
- test(server): cover the GitHub projection rows and the Dashboard brief's input and cache rule
- fix(server): report a review seen pending once it is submitted
- test(web): don't race the setup page's polling in the expired-cookie e2e test
- fix(web): keep the e2e server's secrets in memory so it starts on a Linux runner
- fix(sandboxes): show a sign-in test's result only for the sign-in it tested
- fix(sandboxes): endpoint suggestion map, configuration-only test wording, when a change takes effect
- feat(sandboxes): OpenCode signs in at an OpenAI-compatible endpoint in sandboxes
- fix(server): write the new marker before creating the reset's replacement record
- fix(server): finish an interrupted record adoption, order checks by seq
- fix(server): decide verification record ownership by one rule
- fix(server): never adopt an id-bearing record beside a marker naming none
- fix(server): import lessons only from this home's own set-aside record
- fix(server): an ended run never replaces a newer run's commit status
- test(scripts): register the pull request head fetch's call sites
- fix(server): verification keeps runs, statuses and the record consistent
- fix(server): review a fork's head in the sandbox; a missing listed check decides CI
- fix(server): verification runs on the exact head, one run per head
- fix(web): verification switch never shows a setting it can't change
- fix(server): never resume an outside verification run; CI waits for every listed check
- feat(server): verification mode's core run and the on-request path
- fix(server): map invalid git push remote errors to 400
- docs: list docs guard as in place
- docs: verification overview up to date after phase 1, sync-review.sh and the nightly run
- ci: the nightly run owns its issue by the nightly-e2e label
- ci: report only for the working branch named by HARDEN_BRANCH
- ci: drop the temporary push trigger of the nightly end-to-end run
- ci: end a hung nightly suite with timeout and still list its failures; drop the probe
- ci: TEMPORARY probe: process tree and backtrace of the stalled e2e server
- ci: write the nightly suites' output to a file; TEMPORARY probe of the e2e server start
- ci: TEMPORARY push trigger for the first run on this branch
- ci: nightly end-to-end run on the working branch
- fix(harden): sync-review label fails closed when the read after the write fails
- fix(harden): sync-review label checks the head after the write
- fix(harden): sync-review label re-checks labels after facts, gates first-pass on facts
- feat(harden): sync-review.sh for the sync reviews' mechanical steps
- fix(runner): refuse a push remote that starts with -
- fix(server): keep the verification record unavailable until recheck() reads it all
- docs: verification design answers the second review of #122: base commit in changeKey, factory heads from pr events, reviewer finding text, full alert run before phase 4, stage table order, whole rows in changed records, nullable factory lesson fields
- fix(server): keep the verification record unavailable when Start a new record fails
- docs: verification design answers the review of #122: preflight before a PR only, changeKey from raw fields, late alerts, factory stage map, confirmed findings, nullable check head, intake transaction
- fix(server): set a verification record aside without replacing another file
- docs: match the approval note in AGENTS.md to the Claude permission path
- fix(server): verification record integrity, split the file rules out
- docs: PM review of #122: desktop start-and-quit checks done, preflight keyed by the change, tables bullet, phase split rule
- fix(harden): docs guard scans only the listed inputs and reports one line per hit
- docs: verification design keeps lessons and uses the efficiency the PM's review found; overview roadmap up to date
- docs: say which shell command forms stop for approval in AGENTS.md
- test(harden): docs guard fails when a doc or comment describes removed behaviour
- feat(server): verification records and contracts (phase 1)
- docs(desktop): say where the macOS start check's diagnostics are
- docs(desktop): say that only the Linux and Windows start checks ask /api/settings with the token
- fix(desktop): require the install token, an elapsed-time limit and runner cleanup in the start checks
- docs: verification design fills the CI list from merged pull requests and gates every message to an outside reviewer
- test(desktop): run the Linux start-and-quit check against stand-in apps
- fix(desktop): count no processes as zero in the Windows start check
- ci(desktop): start the Linux and Windows apps before their installers are uploaded
- ci(harden): compare retargeted pull requests, and build valid filler command lists
- docs: verification design names the CI checks, the skipped audit's inputs and the reviewer's first turn
- ci(harden): judge the base's corpus and contracts in the classifier comparison
- docs: verification design answers the review: ownership, outside reviewers, CI reading, local tests default, lesson baseline
- docs: state exactly what RELEASE_APPROVAL=none and a dry run skip
- ci(harden): fail when a classifier change loosens a verdict against the base branch
- fix(harden): name the state of an unenforced ruleset with no target branch
- fix(harden): keep install scripts' caches and temp files in the check's folder; fork-ready rerun command
- docs: qualify the restart watch, docs-only CI and the release approval
- docs: run a sandboxed project's verification tests in its sandbox (owner's decision 2)
- docs: record the owner's verification decisions; explain local tests in sandboxed projects
- fix(harden): encode the whole package name in the registry URL
- feat(harden): setup-fork.sh reports the working branch's protection, read only
- docs: design for verification mode, records and the Verification page
- feat(harden): check the published npm package after a publish
- docs: add a roadmap to the verification overview
- docs: how CodeHarden verifies changes, syncs, releases and updates
- docs(harden): remove wording about an automatic sync merge and a releasing workflow
- test(harden): schema-valid cleanup outcomes in the live Sandboxes page test
- test(harden): direct tests for sandbox wakes, the live Sandboxes page, the compute report and the classifier's disk walk
- fix(harden): refuse a public link origin with a password, and no port 0 for a URL without one
- test(harden): cover the Dashboard merge rule's blockers and acknowledgements, and the files a merge vouches for
- fix(harden): a run's day shares in the compute ledger are never negative
- fix(harden): read option folders from where the tool starts, a work limit per preview pass, and re-read only the part that climbs
- fix(harden): one work budget for a judgement's extra readings, folders capped per command line
- test(harden): the installed app's home inside a prod preview is read by file-system names too
- test(harden): count the walks of each folder a command runs in where paths are read on disk
- fix(harden): bound each file tool's judgement, read trailing dots in linear time, and ask when a reading fails
- fix(harden): a judgement cut short after an extra reading found the app's home keeps the home's weight
- fix(harden): a judgement cut short is read again without the extra readings, and the more severe verdict counts
- fix(harden): judge redirections where the shell is, fold a pattern's root, and count only stuck lookups
- fix(harden): read Windows device, share, trailing-dot and short-name paths in their plain form
- fix(harden): bound the path readings and look on disk afresh for each judgement
- fix(harden): protected paths are compared the way the file system compares them
- fix(harden): Prod preview review fixes
- fix(harden): Prod preview follow-up fixes
- fix(harden): Prod preview review fixes
- fix(harden): Prod preview review fixes
- fix(harden): Prod preview review fixes
- docs(harden): Prod preview: the scratch run after the review fixes
- fix(harden): Prod preview review fixes
- fix(harden): Prod preview review fixes
- docs(harden): Prod preview: what the branch's own code decides
- fix(harden): Prod preview review fixes
- fix(harden): Prod preview review fixes
- docs(harden): Prod preview's tested runs, after the review fixes
- fix(harden): Prod preview review fixes
- fix(harden): Prod preview review fixes and the neutral sandbox layer
- feat(harden): Prod preview copies and stays apart safely, with docs
- feat(harden): Prod preview builds a session's branch and runs it beside the app

## 2026.1201.1935 — 2026-12-01 19:35

### codeharden
- docs: recapture six product screenshots from the current build
- fix(harden): message times key formatters by the zone in effect and read the day in Latin digits
- fix(sandboxes): let a person state the Vercel plan when it can't be read
- feat(harden): timestamps on a conversation's messages and turns
- fix(sandboxes): refuse a team or project change while a runner image is being prepared
- fix(server): count a sandbox run once and show compute apart from tokens
- feat(sandboxes): guided Vercel setup, required and optional panels, and a guarded project change
- fix(harden): What's new keeps a version's own changelog notes when there is no list
- feat(harden): What's new lists every release since the running one
- fix(web): capture a token only once nothing more of it can follow
- fix(server): Vercel sandbox runner that starts after the first link, and say why a start failed
- fix(contracts): read a wrapped token through CR CR LF; docs and changelog for the captured token
- fix(web): read the setup-token from the sign-in terminal and tidy pasted tokens
- docs(readme): side-by-side images as Markdown tables, so the npm README gets absolute image links
- fix(server): name a checkout's version, keep installed packages out of checkout detection, wrap the served-by line
- docs: CodeHarden images under the headings they illustrate
- docs(readme): each section's own image, the dark factory's pipeline under the dark factory
- docs: CodeHarden screenshots from demo data for the README and docs pages
- fix(desktop): ship the runner bundle so the desktop app can prepare Vercel sandboxes
- fix(harden): setup-fork reads every page of the release environment's secret names
- feat(harden): a release code on the desktop installers' approval
- docs: say what leaves the computer in the README's privacy lines
- fix(desktop): the quit watchdog ends an app whose shutdown hangs after Electron closed its handles
- docs: README says where a cloud session's code goes, and that the stops can be changed
- docs: README with product images, cloud sandboxes and the Dashboard

## 2026.1201.1514 — 2026-12-01 15:14

### codeharden
- fix(desktop): give the server five minutes to start under Rosetta

## 2026.1201.1417 — 2026-12-01 14:17

### upstream (leonvanzyl/codeden)
- chore(release): 0.7.11
- feat(web): give each project a Memory page, laid out as a hierarchy (#689)
- chore(release): 0.7.10
- feat(web): show each agent's step on its Floor desk (#666)
- fix(providers): wait for OpenCode's provider and model lists to settle (#660)
- feat(desktop): crash recovery, exit diagnostics and Export Diagnostics (#664)
- fix(providers): use the project's own OpenCode config for its models and sessions (#644)

### codeharden
- docs(harden): keep sync review records in the session report
- docs(changes): note the cross-spawn security fix
- chore(deps): minor updates
- chore(deps): patch updates
- fix(deps): update cross-spawn to 7.1.2 for GHSA-ghv9-86vm-4v8m
- fix(harden): Dashboard says a development preview's buttons are real, sync rule keys on GitHub's own answer
- fix(harden): Dashboard merges land as merge commits, one tick per file, unusual file names protected
- feat(harden): Dashboard demo data in the Dev preview
- fix(harden): Dashboard merge fails closed, acknowledgements list everything and are bound to their words
- test(harden): sandbox spending suites count their runs in this month whatever the time of day
- test(harden): public link suites take preview ports of their own
- feat(harden): Dashboard merge in two tiers: never offered, or offered behind an acknowledgement of each reason
- fix(harden): Dashboard trend leaves the no-project line out of Others, the briefs control reads cleanly, smoother mock trend
- feat(harden): Dashboard briefs: fuller prompt facts, a tighter system prompt, and a test-only script that prints the exact prompts
- feat(harden): Dashboard review: legend, golden yellow, quiet non-merge rows, per-project trend with Issues, Held and Open issues figures, fuller confirms
- fix(harden): Dashboard review: merge checked against what was seen, offered only without hard caps, fuller approvals, real check passes
- feat(harden): Dashboard rows for every cloud sandbox item: must-stop and kept sandboxes, spending caps, public links
- fix(harden): Dashboard keeps today's trend fresh when factory state is unread, and drops a brief in flight when briefs are switched off and on
- feat(harden): Dashboard source for cloud sandboxes: security holds and sandboxes whose stop failed
- fix(harden): Dashboard second review fixes: setup consent in the inbox, fenced branch names, honest trend
- fix(harden): Dashboard review fixes: orchestrator questions, every factory need, honest Ready, brief cache
- docs(harden): the Dashboard and cloud sandboxes, now that both are on harden
- test(harden): Dashboard large-set tests check paging and figures, not wall-clock time
- feat(harden): Dashboard walk fixes, docs, changelog and a test-only real-server launcher
- feat(harden): Dashboard page, gauges, trend strip and sidebar entry
- feat(harden): Dashboard server: rollup, scores, briefs, trend and actions
- feat(harden): Dashboard plan and contracts
- fix(harden): keep the PM's escalation of failing agents, and say where a resumed conversation keeps its instructions
- docs(sandboxes): review fixes 8, the trial without the replaced-turn limit, and the changelog note
- fix(web): the composer says why it takes nothing while a holds record can't be read, and on an archived kept session
- fix(harden): a kept sandbox never wakes while a slot is held under its session; its browser panel says why
- fix(server): stricter handling of what sandbox runners report
- feat(harden): decision style for the project managers and the orchestrator
- docs: say what reviews an upstream sync today
- docs(sandboxes): the trial's steps 5 to 7 as walked, and the second verification's fixes
- fix(harden): the sandbox trial's terminals, previews and setup commands stay on its private PATH
- fix(web): a handed-off or held session's composer is disabled, with the reason
- fix(server): security holds and the ref watch's record keep failing closed
- fix(server): viewing an archived or handed-off session never wakes its kept sandbox
- docs(sandboxes): the phases doc records the local trial and what walking it found
- docs(sandboxes): try it on this computer, step by step against the local trial
- fix(web): the picker catches up with a session's start; the page says what wakes a stopped sandbox
- feat(harden): pnpm harden:try-sandboxes, a local trial of sandboxes with fake services only
- fix(server): a server over another home keeps its sandbox credentials apart from the installed app's
- fix(server): the kept-sandbox stop leaves sign-in tests and starts to their owners
- test(web): the cap takes cents; the holds section shows an unreadable ref-check record
- docs(sandboxes): say what the hold, the cap, kept sandboxes, the records and the picker really do
- fix(runner): a handoff's commit holds each ticked file's bytes on disk; more credential and odd names
- fix(runner): the token gate forwards nothing past an upgrade request until a 101
- fix(web): the spending cap takes any positive amount in cents
- fix(server): a review is a write route; a handoffs record that names nobody holds every possible one
- fix(server): the ref watch's record and the holds' repair fail closed
- fix(server): the minute tick stops a kept or held sandbox; a hold stops its sandbox
- docs(sandboxes): say exactly what the ref watch, the hold, the handoff and the links do
- fix(runner): the token gate refuses ambiguous framing; link use counts only from outside
- fix(server): a security hold holds the session on the server; the ref watch sees every ref
- fix(handoff): no repository hook runs, wider credential names, a book that fails closed
- fix(server): an unreadable must-stop record fails closed; honest swap and image wording
- test(contracts): pick the proxy keys by their header, not a host substring
- style(server): format the live list's answer
- fix(web): the handoff list says nothing was committed after a wake; a must-stop sandbox in the mock UI
- docs(contracts): the unprotected-branch warning says the token works for any ref while a push runs
- docs: the final review's fixes, what sandboxes don't protect against, and a live checklist
- fix(sandboxes): final review of C10: the wip commit takes only confirmed files, read-only covers every write
- fix(sandboxes): final review of C9: links close when switched off, expire, and only use keeps a sandbox awake
- fix(sandboxes): final review of C8: fail-closed stops retried, one lane, the push window watched and capped
- fix(providers): parse ps lines field by field, without a backtracking pattern
- docs: public preview links and Continue on … (C9, C10), and a user guide to sandboxes
- feat: continue a running session on another place (C10)
- feat: opt-in public preview links behind the runner's token gate (C9)
- docs: review fixes 3 (review of C7), the restricted network's limits and what stays open
- fix(web): say what sandboxes don't protect against, and that spending includes snapshot storage
- fix(server): review of C7: link bytes, reclaimed creates, snapshot storage, labels with a book, no auto-resume
- fix(contracts): a sandbox spec carries the person's git identity; a push branch can't start with a dot
- fix(server): a fail-closed stop doesn't wait inside the link's own handshake
- docs: C8 built, the live mechanism check's results, corrected Vercel facts
- feat(web): key delivery per provider and the runner log on the Sandboxes page (C8)
- feat(server): GitHub token and API keys at Vercel's proxy, live policy changes and the runner log (C8)
- feat(contracts): credentials at the provider's proxy, key delivery and the runner log (C8)
- docs: lifecycle.ts is back under the size guideline after the run cap moved out
- fix(server): every Vercel driver call has a deadline, a failed create leaves no sandbox, and each region has an hourly estimate
- docs: cloud sandboxes review fixes 2: the isolated push, install scripts, the cap and the sign-in test
- refactor(server): a run's cap in its own lifecycle module
- fix(server): one slow sandbox runner no longer stalls every dev preview
- fix(server): the sign-in test removes its sandbox on every exit, runs from this computer only and is rate limited
- test(server): upstream's backend list names Vercel Sandbox on a server without the Fake provider
- fix(server): cloud sandboxes stay countable, never hang on a provider and don't extend at the cap
- docs: cloud sandboxes C7, the Vercel live check and its results
- fix(runner): install scripts stay off in a sandbox whatever the repository's settings say
- fix(server,runner): a sandbox's push is named by the server and reads nothing of the clone's git config
- feat(web): Vercel Sandbox on the Sandboxes page: its plan, the runner image's preparation and the restricted network's notice
- feat(server): the Vercel Sandbox driver, its runner snapshot, the link over the API and the restricted network
- feat(contracts): the restricted network policy, the runner's network notice and Vercel Sandbox's keys, regions and prices
- feat(server): cloud sandboxes stop after 5 minutes of waiting; a question's answer goes with the resume
- docs: cloud sandboxes C6, provider sign-in, the push rule and install scripts
- fix(web): sign-in labels keep their case; the mock picker follows the sign-in rule
- feat(web): provider sign-in for sandboxes, the picker's sign-in link and branch protection warnings
- feat(server): provider credentials, the push rule and install scripts for sandboxed sessions
- feat(contracts): provider sign-in, push inspection and branch protection for sandboxes
- docs: cloud sandboxes review fixes, rollback notes and lifecycle wording
- feat(web): waiting stop, live-run estimate and a plain confirm for a new compute ledger
- fix(server): cloud sandboxes fail closed at the spending cap and on every resume
- feat(contracts): waiting stop, live-run bounds, per-region prices and install labels for cloud sandboxes
- docs: bring the vision's upstream-sync sentence in line with the single 48-hour quarantine
- docs: dev previews in sandboxes; cloud sandboxes plan notes what C5 built; changelog fragment
- feat(web): a sandbox session's preview strip, link and confirm dialog say where it runs
- feat: dev previews for sessions that run in a sandbox
- refactor(providers): the dev preview's engine in a shared fork module
- style(server): format the wake hook
- fix(server): a message to a session that needs no wake keeps its delivery order
- feat(web): the mock app's sandboxed session shows the sandbox's stop and wake notes
- docs: cloud sandboxes plan notes what C4 built; changelog fragment
- refactor(server): the scripted provider's account in a file of its own
- feat(web): sandbox usage, spending caps, live figures and the Usage page's compute section
- test(server): lifecycle, compute ledger and spending caps on the scripted backend
- feat(server): cloud sandbox lifecycle, compute ledger and spending caps
- feat(runner): harden.stats reads the runner's cgroup, /proc and disk
- feat(contracts): compute ledger, sandbox prices, spending caps and runner stats
- docs: cloud sandboxes plan notes the C2 review fixes
- fix(server): Delete of a live session's sandbox stops the session first
- fix(server): keep an archived project's sandbox overrides when the page saves
- fix(web): Sandboxes page saves one change at a time, never undoing a newer one
- docs: cloud sandboxes plan records C3 as built, with a changelog note
- feat(web): choose where a session runs from the composer
- feat(server): check and keep where each session runs
- feat(contracts): where a session can run, and a start's hardenPlacement
- fix(web): live sandbox rows line up, and a fresh check reads "just now"
- docs: cloud sandboxes plan records C2 as built, with a changelog note
- fix(harden): sync-merge.sh waits for the checks the approval label started
- test(server): the live-sandboxes suite narrows the start response
- feat(web): Settings › Sandboxes page
- feat(server): Settings › Sandboxes settings, credentials and live sandboxes
- refactor(contracts): a checked backend has no untested state
- feat(contracts): Sandboxes page settings, credentials and API shapes
- docs: cloud sandboxes plan matches C1 as built
- docs(harden): owner-reviewed merges, re-approval after a push, and when to waive
- fix(harden): a waiver stands in for the quarantine only; an explicit path for owner-reviewed syncs
- feat(harden): no sync merges by itself; the owner decides in CodeHarden
- fix(server): fake sandboxes outlive the server's process; tighter gate and id-scan tests
- fix(harden): judge every upstream merge base, and keep upstream's tip out of the release checkout
- fix(server): a sandbox's runner loads the built-in adapters except under the Fake provider
- feat(server): provider-neutral cloud sandbox layer with a scripted fake backend
- fix(harden): switch OpenCode's use of a project's own config off in the fork
- docs: record the owner's decisions on the sandbox plan's open questions
- docs: Claude in sandboxes defaults to the user's subscription token
- docs: sandbox runners load real providers; restores never rewind a journal
- docs: plan for cloud sandbox runners (Vercel first)
- feat(harden): one 48-hour wait for upstream changes, before they are processed
- fix(harden): name the product in upstream's new recovery and diagnostics texts
- fix(web): the dev preview confirmation fits a short window
- test(server): say that the provider-restart test pins current behaviour
- test(server): a reviewer's working turn does not reset an item's provider restarts
- test: cover the running-server check, provider failures, skill switches and project config
- test: cover the sandbox clone check, the diff parsers and the role fallback rules
- fix(harden): the README's sync steps take nothing without a yes from the quarantine helper
- feat(harden): quarantine upstream commits for 48 hours before a sync
- fix(dev-preview): the Dev Servers page's Stop all switches every preview off
- docs(vision): CodeHarden's guidance in the vision format
- test(harden): the vision guard accepts the sentence under a heading
- docs(vision): the fork's sentence first, CodeHarden's name throughout
- feat(dev-preview): Dev Servers page to see every dev preview and stop them
- fix(web): the mock client offers the prepare command for saved settings without one
- fix(dev-preview): prepare again when the install is gone, and suggest a prepare command
- docs: update the project vision
- test(desktop): the update test expects the channel's own repository

## 2026.1124.2205 — 2026-11-24 22:05

### codeharden
- fix(automations): the shipped sync reviews name no repository
- feat(automations): stagger a new project's scheduled starter automations
- fix(dev-preview): the switch offers nothing after a failed lookup, and shows the Secure Foundation notes
- test(automations): the upstream-sync reviews arrive through the started service's events
- feat(dev-preview): show the switch on every thread, off until a person switches it on
- feat(automations): ship the two upstream-sync review automations for hardened forks
- fix(desktop): refuse to pack installers as codeharden in a fork without PACKAGE_NAME
- fix(secure-foundation): the Clerk row says which command answered not logged in
- feat(dev-preview): fill in the settings for a CodeHarden checkout
- feat(secure-foundation): check Clerk with its own CLI, and show the Settings link on phones
- feat(secure-foundation): requirements page before the workflow starts
- fix(server): Secure Foundation follows the template's GitHub Actions secrets step
- fix(server): Secure Foundation checks the Claude token instead of asking for it
- docs(secure-foundation): note that preselecting All modules is the owner's decision
- feat(web): remember the deploy's repository owner and say what an organisation's repository gets
- test(server): pin that configure's manual steps reach the install summary and the last message
- fix(server): Secure Foundation follows the template's install and dev deploy step by step
- docs(harden): say exactly what the cooldown check does, and what the sync reviews do with its status
- fix(harden): close the ways around the release's cooldown check, and keep the sync flow unblocked
- fix(server): read quoted strings and negated mention tests correctly in the workflow scan
- fix(harden): review findings on the sync cooldown
- docs(secure-foundation): repository secrets the project's workflows need
- feat(web): show the missing repository secrets on the Secure Foundation card
- feat(server): list the repository secrets a Secure Foundation project's workflows use
- feat(contracts): the repository secrets a Secure Foundation project's workflows need
- docs(harden): the sync cooldown, where it is enforced and what is an instruction
- feat(harden): hold the 48-hour sync cooldown at the merge, on the pull request and at the release
- fix(web): make the dev preview settings' button follow the state
- ci: run the tests when the root README changes
- docs(readme): say CodeHarden throughout, credit the CodeDen repository on top
- Merge pull request #33 from harperaa/codeden/say-hi-9546
- fix(web): keep the dev preview link on the card after the setup session is archived
- feat(secure-foundation): fill in the dev preview's settings for a new project
- test(server): pin that a preview's commands get no input and no terminal
- ci: build the installers without any cache, and check the tag's commit right after checkout
- ci: write the signing job's steps out, read the gate with actions: read, require one branch rule
- ci: require an approval before the installers are signed and published

## 2026.1123.1325 — 2026-11-23 13:25

### codeharden
- docs(harden): mark release 2026.1123.1237 as superseded by the next release
- fix: review findings on the carried fixes, second round
- fix(secure-foundation): the project page keeps saying automatic work is off after the setup session leaves the snapshot
- fix: review findings on the carried fixes
- test(harden): drift guard for the command in message text, the fork's defaults and carried fixes
- fix(server): keep ignore-scripts and min-release-age for the update install
- fix(server): the project manager releases only factory holds it placed
- fix(providers): stricter handling in the approval check, and long commands read in one pass
- docs(harden): the fork's command, port and home in the remote-access, security and update guides
- fix(harden): name the channel's command in messages and hints
- feat(harden): ship the provider switch at a usage limit off
- feat(secure-foundation): new projects start with automatic work off

## 2026.1123.1237 — 2026-11-23 12:37

Superseded by the next release; not published.

### upstream (leonvanzyl/codeden)
- chore(release): 0.7.9
- fix(providers): classify credential reads through interpreters, package-manager tools and more wrappers (#642)
- chore(release): 0.7.8
- fix(providers): classify scripts on input, tool-run commands and run-time paths (#640)
- fix(server): keep the caller's npm settings out of the update install (#641)
- fix(providers): classify blocks, escapes, wrappers and more write tools (#639)
- feat: switch the orchestrator's and PMs' provider when theirs hits its usage limit (#638)
- feat: Start fresh for the orchestrator and project managers (#636)
- fix(providers): weigh every part of a command and ask for the most severe (#627) (#637)
- fix(server): refuse input to the sessions of an archived project (#635)
- fix: upload attached files so the agent gets a real file, not a bare name (#632)
- fix(providers): ask for commands run in a folder outside the worktree (#614) (#626)
- feat(web): apply a project's permission level to its open sessions (#634)
- fix(server): start a PM's session without a provider only on a ready one (#633)
- feat(server): support HTTPS through Tailscale Serve (#594)
- test(providers): read only complete lines of a fake agent's log while it is written (#631)
- fix(server): move the orchestrator and PMs to the provider chosen in settings (#581)
- feat: hold an issue out of the factory loop; PM stops aren't failures (#593) (#628)
- feat: built-in token saver setting (#602) (#610)
- fix(providers): ask for commands run in a folder outside the worktree (#621)
- chore(github): add issue templates that route security reports privately (#575)
- fix(providers): find CLIs in package managers' folders and show providers' real state (#630)
- bump @anthropic-ai/claude-agent-sdk to 0.3.330 (#572)
- fix(providers): prefer a CLI copy that meets the provider's minimum version (#584)
- fix(runner): stop compiling C# at runtime to read process working directories on Windows (#619)
- fix(providers): OpenCode's `/` menu lists and runs its commands and skills (#617)
- fix(runner): a replaced or closing runner writes nothing of the new runner's (#620)
- fix(server): let go a factory integrator its provider refused while its PR is in verification (#552)
- fix(providers): never start Cursor's browser login from a background check (#618)
- fix(desktop): inherit the macOS login shell PATH (#592)
- fix(desktop): point the macos host build at electron's dist folder (#560)
- feat(web): archive a project from its sidebar menu (#577)
- fix(providers): Auto asks after pops that may not go back, cmd start with a title, and shells started by Start-Process (#550) (#553)
- fix(providers): explain OpenCode's "Model unavailable" and refuse bare model ids (#586)
- fix: say which sessions a project's permission level doesn't reach (#568) (#583)
- feat(server): list the loaded providers in start_session's provider parameter (#582)
- fix(providers): resolve Codex approval paths from the command's working directory (#591)
- fix(server): recognise more test file names in the factory's tests check (#579)
- fix(server): serve artifacts whose names hold non-Latin-1 characters (#580)
- test(runner): read the stalled server's socket so it sees the link drop (#578)
- fix(runner): stop a replaced or hung runner so two never share a home (#590)
- fix: per-project automation last run (#605) and failed-launch toast (#606) (#616)

### codeharden
- fix(server): closing the app waits for previews that are still stopping
- fix(harden): slash commands in OpenCode sessions are sent as plain prompts for now
- fix(server): dev preview follow-ups from review
- feat(server): dev preview rules for starting, stopping and removing
- refactor(server): a preview's processes are ended one by one, each checked against its start time
- fix(web): the dev preview setup hint is a plain link
- fix(server): close the gaps an independent review of the dev preview found
- fix(server): a preview always starts with the command confirmed at that moment
- docs(harden): the dev preview user page, changelog note and guide entries
- feat(harden): a dev command for this repository that takes its ports from the environment
- feat(web): dev preview bar, project settings and limits
- feat(server): dev preview service, routes and contracts

## 2026.1123.1155 — 2026-11-23 11:55

### codeharden
- fix(secure-foundation): closing the dialog ends a Go, and answers edited during a check are checked again
- style(contracts): format the Vercel variable assertion
- fix(secure-foundation): the Doppler token is the only Vercel variable the setup adds
- docs(secure-foundation): comments name the sign-in checks, not a step
- fix(secure-foundation): keep the buttons in reach and show the check's own message on sign-in rows
- test(server): a left-out fake CLI is missing whatever the machine has installed
- docs(harden): a session may sign in to npm for a publish the owner asked for
- fix(harden): the npm release explains a publish E404 and names the sign-in fix
- feat(secure-foundation): one form with Go and a verification view
- test(server): the missing-CLI tests don't find a tool the machine has installed
- docs: checks before a push and in CI, and one request, one pull request
- ci(harden): the pre-push hook runs typecheck and lint only
- ci: run the tests for pull requests into the working branch again
- docs(harden): keep the hook and gate text changes to the sync skip alone
- fix(harden): an allowed line of the drift guard can name two paths
- fix(harden): the pre-push hook lets a sync branch through
- test(harden): the drift guard fails when the vision file is upstream's again
- docs: the project vision is CodeHarden's own

## 2026.1123.0947 — 2026-11-23 09:47

### codeharden
- fix(cli): the warning about an installed version that can't start names the product
- fix(harden): the update banner of a source build says CodeHarden and no longer reports a false update

## 2026.1123.0930 — 2026-11-23 09:30

### codeharden
- fix(web): don't promise a closing list from a setup that stopped early
- feat(harden): the Secure Foundation setup ends with what was created and where to remove it

## 2026.1123.0917 — 2026-11-23 09:17

### codeharden
- fix(harden): never drop a ticked deploy, start one login per service, and word the clone mode truthfully
- docs: the deploy option of Secure Foundation
- feat(web): the deploy option in the Secure Foundation form, off by default
- feat(server): GitHub and Vercel connections, the deploy part of the setup brief and the deployed URL
- feat(contracts): the deploy option of Secure Foundation: the repository, the Vercel scope and what gets created
- fix(server): find the services' CLIs on the person's shell path, read afresh at each check
- docs: the Connections step of Secure Foundation
- feat(web): the Connections step of the Secure Foundation form
- feat(server): ask each service's own CLI whether it is signed in, and run its login from the form
- feat(contracts): the Connections step of Secure Foundation: sign-in state, logins and the Convex team
- fix(harden): make the Secure Foundation folder name in one pass, and never clean up through a link
- test(providers): record the project-commands capability in the Claude fixtures
- docs: Secure Foundation user guide, the fork's template variables and the changelog note
- test(harden): guard the Secure Foundation slots against upstream merges
- feat(web): the Secure Foundation option, its form and confirm step, and the setup status on the project page
- feat(server): create a project from the Secure Foundation template and start its setup session
- feat(contracts): Secure Foundation contracts, the template in the fork's configuration and a capability for project command files

## 2026.1123.0059 — 2026-11-23 00:59

### codeharden
- fix(harden): count the card surface for the wordmark's contrast, and tidy two string replacements
- feat(harden): a red and white shield logo, the CodeHarden wordmark and its own icons
- test: run the installer build step's signing guards, not just read them
- docs: sign a release cut after the strict signature check
- ci: give each system's installer build only its own signing secrets

## 2026.1123.0007 — 2026-11-23 00:07

### codeharden
- test(harden): guard the page and manifest the build names
- ci: take the expected page title from the build's own product name
- ci: expect the product's own name in the served page's title
- feat(server): give Docker sandboxes the fork's own names
- feat(web): name the page and the installed web app after the product
- test(harden): follow strings when skipping comments, check every define block
- docs: how the fork's changes are kept through upstream merges
- test(harden): fail when an upstream merge brings upstream's identity back
- docs: how the desktop installers of a release are built and published
- ci: add a manual workflow that builds the desktop installers of a release

## 2026.1122.2302 — 2026-11-22 23:02

### codeharden
- docs: CodeHarden's own home and app identity, next to CodeDen
- feat: CodeHarden runs as its own app, with its own home, port and app id
- feat(contracts): give the fork its own install identity in the channel module

## 2026.1122.2240 — 2026-11-22 22:40

### codeharden
- docs: how to make your own hardened fork
- feat(sync): add setup-fork.sh to set a hardened fork up on GitHub
- feat(sync): read the upstream, the branches and the package from repository variables
- feat(release): take the release repository from origin and the docs branch from the build
- fix(ci): keep git's hook variables out of the local test run
- ci: run the tests locally before a push while CI's test step is switched off
- docs(release): the owner can ask an agent to run the publish and open npm's approval page
- ci(sync): leave sync pull requests that touch scripts/harden/ for a manual merge

## 2026.1122.2133 — 2026-11-22 21:33

### codeharden
- feat(release): add release.sh and publish.sh, and run release.sh from the sync workflow
- feat(release): add the manual npm release script and skill
- chore(github): link the CodeHarden Skool community from the issue chooser
- chore(github): add issue templates that route security reports privately
- fix(updates): encode the package name as one segment of the registry URL
- style(server): format the registry query
- fix(updates): escape every slash in the registry query and match the API host exactly in the test
- docs: name the codeharden package, command and repository in the user docs
- docs: point the desktop download links at the channel's releases and add the changelog note
- feat(web): build release, docs and command text from the update channel
- feat(desktop): update from the channel's GitHub releases, quietly without a feed
- feat(updates): self-update from the channel's npm package
- feat(contracts): add the update channel module and its build-time define
- docs: add the changelog note for the version display
- feat(desktop): show the version line in the window title, About and the start-up lines
- feat(web): show the version line in Settings > About from the server's fields
- feat(cli): show the CodeHarden and upstream versions in --version, help, doctor and the start-up line
- feat(server): report the CodeHarden and upstream versions in health and the snapshot
- build: inject the CodeHarden version from VERSION at build time
- feat(contracts): add the CodeHarden version module and version API fields
- fix(providers): locate a supported CLI copy before a runner's first session
- docs: a review started from a session is Read-only; PM and factory sessions take the project's default
- docs: what the autonomy mode changes about approvals, and where other levels come from
- test(server): cover the back-off states the provider listing really shows
- fix(server): say exactly what start_session and defaultProvider do with a provider id
- docs: say exactly when a role session moves provider and what is dropped
- fix(server): keep a retired role session retired, and leave one with a message on its way
- docs(server): say exactly which artifact names failed before (#68)
- docs(server): state the tests check's test-file rules and limits exactly
- docs(workbench): say which shells start as a login shell on macOS
- test(providers): cover every shell that starts as a login shell on macOS
- docs: say which sessions block archiving a project
- fix(web): block archiving a project for every working session status
- fix(server): refuse to archive a project with working sessions
- refactor(contracts): share the list of active session statuses
- fix(providers): prefer a CLI copy that meets the provider's minimum version
- feat(server): list the loaded providers in start_session's provider parameter
- docs: where a session's permission level comes from
- test(providers): sed that only prints runs freely at Auto
- fix(server): update_project says existing sessions keep their level
- fix(web): name the open sessions a project's permissions don't reach
- fix(server): serve artifacts whose names hold non-Latin-1 characters
- fix(server): recognise more test file names in the factory's tests check
- fix(server): move the orchestrator and PMs to the provider chosen in settings
- test(runner): read the stalled server's socket so it sees the link drop
- feat(web): archive a project from its sidebar menu
- fix(runner): start macOS terminals as a login shell

## 2026.1122.2006 — 2026-11-22 20:06

### upstream (leonvanzyl/codeden)
- starts from 91155115: Auto: `Invoke-WebRequest … -OutFile <outside>` and PowerShell's `${C:\path}` file syntax read and write files outside the worktree without asking (#548)

### codeharden
- ci: release CodeHarden after merged upstream syncs
- ci: merge approved upstream sync pull requests after 48 hours
- docs: introduce CodeHarden
