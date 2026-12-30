# Publishing CodeHarden's desktop installers

The desktop app's installers are built on GitHub, by the "Desktop installers" workflow (`.github/workflows/harden-desktop.yml`), for the releases you choose, and attached to that release on GitHub. An installed app looks for updates in the latest published release of this repository, so a release only needs installers when you want desktop users to get it. Nothing here touches npm ([Publishing to npm](codeharden-npm-release.md) is separate), and the workflow never starts by itself. A run that signs and publishes waits for your approval on GitHub first ([Approval before signing and publishing](#approval-before-signing-and-publishing)); a rehearsal never does.

## Every time

1. **Have a release tag.** A CodeHarden release is a tag `v<VERSION>` on `harden`, made with `scripts/harden/release.sh --push` (no workflow makes one). The tag must contain this workflow's packaging: `v2026.1122.2240` and earlier build an app that is still named CodeDen, so don't run the workflow for them.

2. **Rehearse.** On GitHub: **Actions › Desktop installers › Run workflow**, on the branch `harden`, with the tag and **dry-run** ticked (the default). Or from a terminal:

   ```sh
   gh workflow run harden-desktop.yml --repo harperaa/codeharden --ref harden -f tag=v2026.0105.0518 -f dry-run=true
   gh run watch --repo harperaa/codeharden
   ```

   It builds on Windows, macOS and Linux, checks that the update files (`latest*.yml`) carry the release's version, checks the signatures of the macOS apps in the `.dmg` and `.zip` files, starts the app taken out of each `.dmg` until its server and runner answer and checks that it quits (`apps/desktop/scripts/check-mac-signature.sh`), starts the Linux and Windows apps the same way and requires each to answer and stop ([What each run starts](#what-each-run-starts)), and keeps the installers as artifacts of the run for 14 days (`desktop-windows-latest`, `desktop-macos-latest`, `desktop-ubuntu-latest`). No release is created or changed. A dry run is always **unsigned**: it reads no signing secret and nobody is asked to approve it. Its first job, "Check the tag", also says whether the approval is set up: a notice that the environment `release` requires a review, or a warning that names what a real run would stop on.

3. **Publish.** Run it again for the same tag with **dry-run** off (`-f dry-run=false`), on `harden`. The run stops and waits for you: open its page, press **Review deployments**, tick `release`, type the current six-digit code from your authenticator app as the comment ([the release code](#the-release-code)) and press **Approve and deploy** ([what approving looks like](#approving-a-run)). Then the macOS and Windows installers are built and signed. After all three systems have built, one job creates the GitHub release as a draft (if the tag has none; its notes are the version's entry in `CODEHARDEN-CHANGELOG.md`), attaches every file, the update files last, and only then publishes the release and marks it latest.

4. **Check it.** The release page lists:

   | System | Files |
   |---|---|
   | Windows | `CodeHarden-Setup-<version>.exe`, its `.blockmap`, `latest.yml` |
   | macOS | `CodeHarden-<version>-arm64.dmg`, `CodeHarden-<version>-x64.dmg`, the two `.zip` files the updater downloads, their `.blockmap` files, `latest-mac.yml` |
   | Linux | `CodeHarden-<version>-x86_64.AppImage`, `codeharden_<version>_amd64.deb`, `latest-linux.yml` |

   The publishing job refuses to go on unless the installers, the `.dmg` and `.zip` files for both architectures and the three `latest*.yml` files are there (by pattern); the `.blockmap` files are attached when the build made them.

   `<version>` is the npm form of the release (`2026.105.518` for the tag `v2026.0105.0518`): leading zeros are stripped, because the app's version must be valid semver.

**If a system fails, or you reject the review,** nothing is attached: the publishing job only runs when all three built. Fix the cause and run it again. **If the publishing job itself fails partway,** the release is left as it was (a draft when the workflow created it), and running the workflow again for the same tag replaces the files and finishes the job. A draft is invisible to installed apps.

## Approval before signing and publishing

A real run (dry-run off) signs nothing and publishes nothing until a person has approved that run on GitHub. A dry run is not affected: it uses no environment, needs no approval and is given no secret.

**How it works.** The signing secrets are not repository secrets any more. They are kept in a GitHub *environment* called `release`, which has **Required reviewers**. A real run's macOS and Windows jobs name that environment, so GitHub does not start them, and does not let them read the environment's secrets, until a reviewer has approved the run. The job that attaches and publishes needs both of those jobs, so it can't start before the approval either, and it never starts when the review is rejected.

**One approval per real run.** The macOS job and the Windows job wait at the same moment for the same environment, and GitHub's review is given per environment for the run, so one review releases both. The publishing job names no environment on purpose: as a third job in the environment, starting an hour after the first two, it would ask again. Linux has nothing to sign; its build needs no approval and starts at once, but its files stay artifacts of the run until the publishing job runs. Expect a re-run of a failed signing job to ask again: it is a new job in the environment.

**Why the secrets move.** A repository secret can be used by any workflow on any branch: anyone who may push a branch can write a workflow that reads it, with no approval. An environment's secret can only be read by a job that names the environment, started from a branch the environment allows, after the review. While a repository-level copy of a signing secret exists, the approval does not protect that secret, which is why the last setup step deletes the copies.

### Set it up, once

You do these steps yourself, signed in to GitHub as the repository's owner. **No agent creates the environment, enters or reads a secret, or approves a run.** Keep the order: it is the one in which no real run can publish an unsigned app in between.

1. **Create the environment.** **github.com/harperaa/codeharden › Settings › Environments › New environment**, name it `release` (exactly; the workflow names it), **Configure environment**. If `release` is already in the list, open it instead.

2. **Required reviewers.** Tick **Required reviewers**, add yourself, and leave **Prevent self-review** off: with it on, the person who started a run can't approve it, and when you are the only reviewer nobody could. (Up to six people or teams can be listed; one approval is enough.) Untick **Allow administrators to bypass configured protection rules**, so that there is no second way past the review. Press **Save protection rules**.

3. **Only `harden` may use it.** Under **Deployment branches and tags** choose **Selected branches and tags**, press **Add deployment branch or tag rule**, ref type **Branch**, name pattern `harden`, **Add rule**. GitHub matches this rule against the branch a run was *started on* (the branch chosen in "Run workflow"), not against the tag given as input, so `harden` is the right rule and a tag rule is not needed. It is what keeps a workflow file on some other branch from asking for the secrets: only the workflow as it is on `harden` can. Not "Protected branches only": that admits every protected branch, and every branch when none is protected. Add no second rule: the workflow refuses a real run unless this one rule, the branch `harden`, is the only one.

4. **Add the signing secrets to the environment.** On the same page, **Environment secrets › Add environment secret**, once per secret: the five macOS ones (`CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) and, if you sign for Windows, `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`. GitHub never shows a saved secret again, so they can't be copied over from the repository's: enter each value again ([Signing with an Apple Developer ID](#signing-with-an-apple-developer-id) says what each one is; export the `.p12` from your keychain again, with a new password if you like, and make a new app-specific password if you no longer have the old one).

5. **Add the release code's key.** Make your own key, add it to your authenticator app and store it as the environment secret `RELEASE_TOTP_SECRET`: [Setting up the key](#setting-up-the-key) has the steps. Without it every real run stops after the approval.

6. **Have the workflow that names the environment on `harden`:** merge the change that added the approval (once; it is there for good). Until then a real run works as before, from the repository-level secrets.

7. **Rehearse.** Run the workflow for a release tag with **dry-run** on (this also shows that GitHub accepts the new workflow file). Its "Check the tag" job says: *The environment "release" requires a review … and only harden may use it: a real run waits for an approval before it signs or publishes.* A warning there instead names what is missing; fix it and run the dry run again.

8. **Delete the repository-level copies.** **Settings › Secrets and variables › Actions › Repository secrets**: delete the same names there. Only now are the secrets behind the approval. (Don't delete them before step 6: the old workflow would then build an unsigned app in a real run and publish it.)

**If a step was skipped,** a real run stops instead of publishing something unsigned or unapproved:

| What is wrong | What a real run does |
|---|---|
| The environment `release` doesn't exist | Stops in its first job, before anything is built. (GitHub would otherwise create the environment the moment a job names it, with no reviewers and no secrets, and the run would go through unapproved.) |
| It has no required reviewers, or anything but the one branch `harden` may use it (no rule, "Protected branches only", a second rule, a pattern, a tag rule) | Stops in its first job, naming which. |
| The run was started on another branch than `harden` | Stops in its first job. |
| The environment has no macOS signing secrets | Asks for the approval; then the macOS job stops in its first step, within seconds and before anything is checked out. Nothing is published. |
| Only some of the five macOS secrets are there | The macOS job stops before packaging and names the missing ones, as before. |
| The environment has no `RELEASE_TOTP_SECRET`, or the approval's comment is not the current code, or someone other than the repository's owner approved | Asks for the approval; then each signing job stops in its first step, before anything is checked out. Nothing is signed or published ([The release code](#the-release-code)). |

The first three are read from the environment's settings, which anyone who can read the repository can read. Whether the environment has its *secrets* can't be known before the approval: a workflow's token can't list an environment's secrets, so the first step of the approved job looks (it learns only whether they are set, never a value). That step can't tell an environment's secret from a repository-level one of the same name either; step 8 is what makes sure of that.

### Approving a run

After you start a real run, its page (**Actions › Desktop installers ›** the run) shows that `release` is waiting for review, and GitHub notifies the reviewers. Press **Review deployments**, tick `release`, type the current six-digit code from your authenticator app into the comment box (the code alone), and press **Approve and deploy**. **Reject** fails the run; nothing is signed or attached. A run nobody reviews fails by itself after 30 days.

Before you approve, look at what you are approving: the run's title names the tag and says "sign and publish", its page says who started it, and the "Check the tag" job's log names the commit.

**Who can approve:** the people (or members of the teams) listed as required reviewers, and nobody else once the administrators' bypass is off. One approval is enough to start the jobs, but only the repository owner's approval with the release code lets them sign and publish.

**GitHub does not ask for a one-time code or a passkey at the moment you approve.** It relies on your signed-in session, and the passkey or two-factor step happened when that session signed in. The same holds for anything else that holds your sign-in: GitHub's API accepts an approval from a token of a required reviewer, and the `gh` command on a computer where you are signed in holds such a token. That is what the release code adds: the code is on your phone, not in your sign-in, so an approval sent with your token alone starts the jobs and they stop at once. Keep two-factor authentication (or a passkey) on the account all the same. An agent working in this repository never approves, rejects or bypasses a review, never changes the environment, and never sees the key or a code.

### What it does not do

- **It gates this workflow and the signing identity, not GitHub releases as such.** Someone with write access to the repository can still create a release by hand and attach files to it. What they can't do without your approval is sign with your Developer ID, and a macOS app only replaces itself with one signed by the same developer.
- **An administrator can undo it.** Whoever administers the repository can change the environment's rules. With one owner that is you.
- **An approved run executes the tag's code with the secrets.** The packaging scripts and dependencies of the tag you name run in the signing jobs. The workflow only accepts a tag whose commit is part of `harden`, so it is code that reached `harden` the usual way, and it builds only the commit it checked (a tag moved while the run waits stops the run). The build jobs use no cache, so nothing an earlier run left behind ends up in a signed app. An *older* release tag is still older code, with the dependencies it had then: build the release you just made, not an old one, unless you mean to.
- **A signed build can't be rehearsed.** A dry run is unsigned, so the Developer ID signature, the notarization and Gatekeeper's verdict are first checked in the real run, before anything is attached: if that check fails, the release is untouched.

### Two repository variables

| Variable | Unset | Other values |
|---|---|---|
| `SIGNED_INSTALLERS` | `macos`: a real run must sign the macOS app, and stops when the environment has no macOS signing secrets | `macos windows` once you sign for Windows too; `windows`; `none` for a repository that publishes unsigned installers |
| `RELEASE_APPROVAL` | `required`: a real run stops unless the environment `release` exists, has required reviewers and admits the default branch only | `none`: publish without an approval; the environment's rules are not checked, and a run nobody approved needs no release code |

`RELEASE_APPROVAL=none` is for a fork that can't have reviewers: GitHub offers required reviewers for public repositories on every plan, and for private ones only on GitHub Enterprise. CodeHarden's own repository leaves both variables unset.

## The release code

A real run signs and publishes only when the approval carries a second factor: the current six-digit code of an authenticator app, typed as the approval's comment. The key behind the codes is a secret of the environment `release`, `RELEASE_TOTP_SECRET`; the same key is in your authenticator app and nowhere else.

**The key is per repository.** Whoever owns a fork makes their own key for their own `release` environment. Nothing is shared with, or inherited from, CodeHarden's repository or the repository you forked: GitHub never copies secrets into a fork, and a key someone else made would let them type your codes. A fork must set this up before its first real run with a workflow that has this check; until then a real run stops after the approval.

**What is checked.** The first step of each signing job (macOS and Windows), before anything is checked out, reads the run's review history from GitHub and runs `scripts/harden/release-code.mjs` (from the commit the run's workflow came from, so an older tag doesn't matter). It passes only when:

1. the run has an approval of the environment `release` by the repository's owner (the account that owns the repository; logins compared without regard to case), and
2. that approval's comment, with spaces at either end removed, is exactly six digits, and
3. it is the code of `RELEASE_TOTP_SECRET` (time-based, RFC 6238: SHA-1, 30-second steps, six digits) for the moment the job checks it, up to four steps (two minutes) before it or one step after it. GitHub's review history records no time for a review, so the job's own time is used, and the steps before it leave room for a runner that takes a moment to start.

Both signing jobs start from the one approval and check the same code; you approve once. The check prints only whether it passed and who approved, never the key, the code expected or the comment. If the secret is missing or empty, the run stops there (it never goes on without the check). A repository with `RELEASE_APPROVAL=none` whose run nobody approved has no comment to check, so it goes on; any approval that does exist must carry the code.

### Setting up the key

You do these steps yourself, on your own computer, signed in to GitHub as the repository's owner. **No agent makes, sees, stores or types the key or a code.**

1. **Make a key** (20 random bytes, base32), in a terminal:

   ```sh
   python3 -c "import base64, secrets; print(base64.b32encode(secrets.token_bytes(20)).decode())"
   ```

   It prints 32 letters and digits. Don't save it in a file, a note or a chat.

2. **Add it to your authenticator app** as a key entered by hand: choose "enter a setup key" (the wording varies), give it a name such as `CodeHarden release`, paste the key, and choose **time-based** if asked (6 digits, 30 seconds and SHA-1 are the defaults). The app now shows a new six-digit code every 30 seconds.

3. **Store it in the environment.** **Settings › Environments › release › Environment secrets › Add environment secret**, name `RELEASE_TOTP_SECRET`, paste the same key, **Add secret**. Not as a repository secret: the jobs that check the code read the environment's. Or from a terminal, typing or pasting the key when `gh` asks for it (it is read from the prompt, never from the command line):

   ```sh
   gh secret set RELEASE_TOTP_SECRET --env release --repo <owner>/<repo>
   ```

4. **Close the terminal** (or clear it) so the key isn't left on the screen or in its scrollback.

5. **Check** that the secret is there: `scripts/harden/setup-fork.sh` looks for it by name in its "Desktop installers" section (it never reads or prints a value), or `gh secret list --env release --repo <owner>/<repo>`. A dry run can't see an environment's secrets and only reminds you of the code.

Make sure the owner's account is listed by name under **Required reviewers** (the dry run's "Check the tag" job warns when it isn't), and keep **Prevent self-review** off ([Set it up, once](#set-it-up-once), step 2).

### Approving a real run now

Start the run, open its page, press **Review deployments**, tick `release`, open your authenticator app and type the code it shows into the comment box, nothing else, then press **Approve and deploy**. Do it while the code is fresh; a code that changed a few seconds ago still passes. The macOS and Windows jobs start, check the code within seconds, and go on to build and sign.

**A wrong code, an old one, or no code** stops both signing jobs at their first step with *The approval comment is not a valid code: run the workflow again and type the current code when approving.* Nothing has been checked out, signed or attached, and the publishing job does not start. Start the workflow again for the same tag (or **Re-run failed jobs**, which asks for a new approval; type a fresh code there too). An approval by someone other than the owner stops the same way and names who approved.

**What others can see.** The comment is stored with the review: GitHub's review history for a run is readable by anyone who can read the repository, so on a public repository the code you typed is public once you approve. A code is worth nothing after its window, a few minutes at most.

### Replacing a lost key

If your phone is lost or the key may be known to someone, make a new one: steps 1 to 3 again, storing the new key under the same name `RELEASE_TOTP_SECRET` (it replaces the old one; GitHub never shows the old value), then delete the old entry from your authenticator app. Only someone who may edit the environment's settings (an administrator of the repository) can do this; nobody can read the old key back.

### What the release code does not do

- **It doesn't stop someone who administers the repository.** A token with admin rights on the repository (the `gh` sign-in of its owner has them) can also replace `RELEASE_TOTP_SECRET` with a key of its own, change the environment, set `RELEASE_APPROVAL` or change the workflow on `harden`. What it can't do any more is approve a run with one quiet API call: getting past the code takes a change to the repository's settings, which GitHub records in the repository's history and the secret's "updated" date.
- **A code can be used twice inside its window.** The check holds no state: if someone could read the code from your approval (it is public on a public repository) and approve another run within the same couple of minutes, that run would pass too. Two runs for the same tag can't overlap (the workflow lets one run per tag at a time), but runs for different tags can.
- **The approver is the repository's owner account.** In a repository an organization owns, that owner is the organization, which can't approve a run, so a real run can't pass the check there. Such a fork needs a change to the check first (a named approver, as `SYNC_WAIVER_APPROVERS` is for waivers).
- **It trusts the job's clock and GitHub's record of the review.** A runner whose clock is far off would refuse good codes; GitHub's hosted runners keep their clocks synchronised.

If the check wrongly refuses a correct code, don't take it out by hand: report it, and the fix goes through a pull request into `harden` like any other change to this workflow.

## What each run starts

Every build job starts what it built, after packaging and before anything is uploaded: a dry run and a real run alike. Each start uses a new, empty home in a temporary folder, a random port, the Fake provider and no window (`--hidden`), with the update check, GitHub sync and built-in providers off, so the app makes no network use beyond its own server on 127.0.0.1. Within a limit, the app must start its server, which must answer `/api/health`, and a runner that is alive; then it must stop. On Linux and Windows the server must also answer `/api/settings` with the new home's install token (`/api/health` needs no token); the macOS check (`check-mac-signature.sh`, read from the tag being built) asks `/api/health` only. A start that fails, a missing answer, a dead runner or a hang fails the job. On Linux and Windows the job summary shows the app's output and the tails of its logs; on macOS they are in the step log of "Check the macOS signatures".

| System | Started | Not started | How it is stopped |
|---|---|---|---|
| macOS | The app from each `.dmg`: the one for the runner's own architecture natively; x64 on an Apple silicon runner under Rosetta (its slow quit there is only a warning). An Intel runner starts x64 natively and doesn't start arm64. | The `.zip` files (the updater's): their signatures and Gatekeeper's verdict are checked, they are not started. | SIGTERM; it must exit within the limit. |
| Linux | `linux-unpacked/<app>`, with Chromium's sandbox made setuid root as the `.deb` installs it (or `--no-sandbox` where there is no `sudo`, which the summary says). Each `.AppImage`, unpacked with its own `--appimage-extract` (GitHub's runners have no FUSE to mount it) and started through its `AppRun` with `--no-sandbox`. Both under a virtual display (Xvfb). | The `.deb`: it needs a system-wide install. | SIGTERM; it must exit within the limit. |
| Windows | `win-unpacked/<Product>.exe`, then the installer `*Setup*.exe` run silently into a temporary folder (`/S /D=<folder>`) and the app it installed, uninstalled silently afterwards. | | Windows has no SIGTERM. The check first sends the close request (`taskkill` without `/F`); the app's window closes into the tray by design, so it then ends the app's process tree (`taskkill /T /F`) and requires every process of the app to be gone. The summary says which of the two ended it: Windows checks that the app starts and stops cleanly, not a graceful quit. |

An app that quits in time only because its own quit watchdog ended it (exit status 137: its main thread hung while quitting) gets a warning in the job, with its logs, not a failure, on macOS and on Linux. On Windows the silent uninstall after the installer's check is best effort: its result is not checked, one that doesn't finish within the limit is stopped, and neither fails the job.

The checks are `apps/desktop/scripts/check-mac-signature.sh`, `check-linux-launch.sh` and `check-windows-launch.ps1`. The workflow reads the Linux and Windows ones from the commit the run started on, not from the tag it builds, so a tag made before they existed is checked too. Run one yourself against a `pnpm desktop:dist` folder:

```sh
bash apps/desktop/scripts/check-linux-launch.sh apps/desktop/release
pwsh -NoProfile -File apps/desktop/scripts/check-windows-launch.ps1 apps/desktop/release
```

On your own Apple silicon Mac, `bash apps/desktop/scripts/check-mac-signature.sh apps/desktop/release` checks both apps' signatures and starts only the arm64 one. An Intel app started there makes macOS tell you that this version of the app will not open in macOS 28. `ROSETTA_LAUNCH=1` starts the Intel app through Rosetta anyway; in GitHub Actions that is the default, and `ROSETTA_LAUNCH=0` turns it off there, for a build whose files an Intel runner checks as well.

Packaging itself keeps each Mac app to its own architecture: `apps/desktop/scripts/harden-mac-arch.mjs`, called by electron-builder's afterPack hook in every build (`pnpm desktop:build` included), removes node-pty's and the keychain module's files for other systems and architectures, then fails the build when any file in the `.app` is a program for another one. An Intel copy on an Apple silicon Mac moves to the arm64 build with its next update: the updater picks the arm64 archive from `latest-mac.yml` by the Mac's processor, not by the running app's.

On your own Windows computer the installer is not run unless you add `-Install` (it could replace an installed copy of the app); without it only the unpacked app is started, and the summary says so. `LAUNCH_LIMIT` sets the limit in seconds (90 on Linux, 120 on Windows).

## Signing

The macOS app is signed with a Developer ID and notarized. There is no Windows certificate, so the Windows installer is unsigned: it works, and the system warns once. A dry run's installers are unsigned on every system.

| System | Without a certificate | With one |
|---|---|---|
| Windows | SmartScreen shows "Windows protected your PC"; the user chooses **More info**, then **Run anyway**. The app updates itself. | A code-signing certificate (`.pfx`) names the publisher in the prompt. SmartScreen still warns until the certificate has a reputation; an EV certificate has one from the start. |
| macOS | The app is signed ad hoc and not notarized. macOS says it can't verify the developer; the user allows it once under **System Settings › Privacy & Security › Open Anyway**. **It can't update itself**: macOS only lets an app with a Developer ID replace itself, so new versions are downloaded from the release page and dragged over the old one. Settings › About says so. | A Developer ID Application certificate and notarization (an Apple Developer account) make it open without a warning and update itself. |
| Linux | AppImage and `.deb` are not signed; nothing warns. The AppImage updates itself, the `.deb` through the downloaded package. | Nothing to change. |

[The desktop app](desktop.md#unsigned-builds) has the steps a user follows.

In a real run each system's build is given its own secrets, from the environment `release`, and nothing else. A dry run is given none:

| System | Secrets | Notes |
|---|---|---|
| macOS | `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | All five or none. With only some of them the macOS job stops and names the missing ones. With none of them a real run stops too, unless `SIGNED_INSTALLERS` says macOS is published unsigned. |
| Windows | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Both or neither. Windows never receives `CSC_LINK`: electron-builder would fall back to it and try to sign the installer with the Apple certificate. |
| Linux | none | |

Besides those, the environment holds `RELEASE_TOTP_SECRET`, the key of the release code. The macOS and Windows jobs read it in their first step only, to check the code in the approval; it is required for every real run ([The release code](#the-release-code)).

## Signing with an Apple Developer ID

You do these steps yourself, signed in to your Apple account and to GitHub. **The secrets are entered by you in the settings of the environment `release`** ([Approval before signing and publishing](#approval-before-signing-and-publishing) sets it up). **No agent ever sees, creates or handles them**, and they are never printed by the workflow.

1. **Create the certificate.** On your Mac open **Keychain Access › Certificate Assistant › Request a Certificate From a Certificate Authority**, enter your email and name, and choose **Saved to disk**. At [developer.apple.com/account](https://developer.apple.com/account) go to **Certificates, IDs & Profiles › Certificates › +**, choose **Developer ID Application** (not "Developer ID Installer", and not "Apple Development"), upload the request file, download the certificate and double-click it so it lands in your login keychain. Only the account holder of the developer team can create this kind.

2. **Export it as a `.p12`.** In Keychain Access, under **My Certificates**, find "Developer ID Application: <your name> (<team id>)". It must show a private key under it when expanded. Right-click it, **Export**, file format **Personal Information Exchange (.p12)**, and set a strong password you will use nowhere else.

3. **Turn it into text**, straight to the clipboard, so the file's content never appears in a terminal:

   ```sh
   base64 -i DeveloperID.p12 | pbcopy
   ```

4. **Make an app-specific password** for notarization: [account.apple.com](https://account.apple.com) › **Sign-In and Security › App-Specific Passwords › +**. It looks like `abcd-efgh-ijkl-mnop`. This is not your Apple account password.

5. **Add the five secrets** at **github.com/harperaa/codeharden › Settings › Environments › `release` › Environment secrets › Add environment secret** (not as repository secrets: those can be read without an approval):

   | Secret | Value |
   |---|---|
   | `CSC_LINK` | The base64 text from step 3 |
   | `CSC_KEY_PASSWORD` | The password you set when exporting the `.p12` (step 2) |
   | `APPLE_ID` | The email address of your Apple developer account |
   | `APPLE_APP_SPECIFIC_PASSWORD` | The app-specific password from step 4 |
   | `APPLE_TEAM_ID` | The ten-character team id: developer.apple.com/account › **Membership details**, or the part in brackets in the certificate's name |

   Then delete the `.p12` file from your disk (the certificate stays in your keychain), and clear the clipboard by copying something else.

6. **Run the workflow** for a release tag made after the secrets were added (cut a new release first: the workflow runs the signature check of the tag it builds, and `v2026.1122.2302` has the older, lenient one), with **dry-run** on first: that checks the build, unsigned. Then run it with **dry-run** off and approve it with the current release code as the comment ([The release code](#the-release-code)). The macOS job's log says "signing with the Developer ID certificate and notarizing". Apple's notarization is waited for inside that step and can be slow, most of all for an app Apple has not seen before: the first signed build here spent 46 minutes in it, so the signing job for macOS is allowed two hours. The signature check is then strict: it fails unless each app is signed with your Developer ID, has Apple's notarization ticket stapled to it, and is accepted by Gatekeeper as a downloaded app, and nothing is attached to the release unless it passes.

**What changes for people using the app:**

- It opens on first launch without the "can't verify the developer" warning and without **Open Anyway**.
- It updates itself, like the Windows and Linux apps, and **Settings › About** no longer says that this macOS build can't update itself. The app decides this by looking at its own signature each time it starts (`macSigned` in `apps/desktop/src/main/system.ts`: a "Developer ID Application" authority), so nothing else needs to be switched on.
- **Someone on an earlier, unsigned build installs the signed one by hand, once:** an unsigned app can't replace itself, so they download the new `.dmg` from the release page and drag it over the old app. From then on it updates itself. Their data is untouched.

**Keep in mind:** a Developer ID certificate is valid for five years, and apps signed with it keep working after it expires, but new builds need a new one. If the secrets are ever exposed, revoke the certificate at developer.apple.com and the app-specific password at account.apple.com, then make new ones.

### Signing the Windows installer

A Windows code-signing certificate is a separate purchase from a certificate authority. With a `.pfx` file: base64 it the same way, add `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` as secrets of the environment `release`, and set the repository variable `SIGNED_INSTALLERS` to `macos windows`, so that a real run can't publish an unsigned installer again. Certificates that live on a hardware token or in a cloud signing service (most new ones do) can't be exported to a `.pfx` and need a change to the workflow first.

## Good to know

- **Manual only.** The workflow has no `push` or schedule trigger. Upstream's Release workflow stays disabled: it reacts to every `v*.*.*` tag, which CodeHarden's tags match, and publishes to npm.
- **What may write.** The build jobs run the repository's code with a read-only token. One job has `contents: write`; it runs no code from the repository and only moves the built files onto the release.
- **What holds a secret.** Only a real run's macOS and Windows jobs, after the approval. The job that checks the tag, a dry run's builds, the Linux build and the publishing job hold none.
- **Installed apps** read the latest *published* release. A release with no installers is "up to date" to them, quietly, so a CodeHarden release without desktop installers is fine.
- **Sync pull requests.** The workflow file, `apps/desktop/scripts/` and `apps/desktop/electron-builder.config.mjs` are protected paths of the "Upstream sync merge" workflow (`PROTECTED_PATHS`): no workflow merges a sync, and `scripts/harden/sync-merge.sh` refuses one that changes a protected path unless the owner said yes to that head after the second review named the paths (`--owner-reviewed`), and the sync rule holds ([The 48-hour quarantine](codeharden-sync-cooldown.md)). The quarantine report and waiver workflows are protected the same way.
- **A fork's own app.** In a fork the installers are the fork's: named after its `PACKAGE_NAME` repository variable (and the optional `PRODUCT_NAME`, `APP_ID`, `DEFAULT_PORT`), updating from the fork's own releases. The workflow refuses to run in another repository until `PACKAGE_NAME` is set. A fork's real run needs its own `release` environment, or the two variables that say it publishes unsigned and unapproved ([Two repository variables](#two-repository-variables)).
- **Build one yourself:** `pnpm desktop:dist` makes the installers for the system you are on, in `apps/desktop/release/`.
- **Installers are a release, also on your own computer.** Every packaging run that makes installers (`pnpm desktop:dist`, and this workflow with or without `dry-run`) sets `HARDEN_RELEASE_PACK=1` for itself (`apps/desktop/scripts/package.mjs`; the rule is in `scripts/harden/channel-define.mjs`). In a checkout whose `origin` is not CodeHarden's repository it then stops until `PACKAGE_NAME` is set (and `RELEASE_REPOSITORY`, when the checkout has no GitHub `origin`), instead of packing the fork's app with CodeHarden's update channel. A dry run is strict too, because it rehearses the release. The unpacked app (`pnpm desktop:build`), `pnpm desktop:dev` and the tests only warn. The check reads the variables at packaging time: build and package with the same ones, as `pnpm desktop:dist` and the workflow do.
