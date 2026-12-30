# CodeHarden's desktop installers

The desktop app's installers are built on GitHub by the "Release CodeHarden" workflow (`.github/workflows/harden-release.yml`), as one part of a release: [Releasing CodeHarden](codeharden-release.md) has the command, the checks and the one-time setup. This page is about the installers: which files there are, what is started and checked, signing, and the optional approval by a person.

An installed app looks for updates in the latest published release of this repository.

## What a release contains

| System | Files |
|---|---|
| Windows | `CodeHarden-Setup-<version>.exe`, its `.blockmap`, `latest.yml` |
| macOS | `CodeHarden-<version>-arm64.dmg`, `CodeHarden-<version>-x64.dmg`, the two `.zip` files the updater downloads, their `.blockmap` files, `latest-mac.yml` |
| Linux | `CodeHarden-<version>-x86_64.AppImage`, `codeharden_<version>_amd64.deb`, `latest-linux.yml` |

`<version>` is the npm form of the release (`2026.105.518` for the tag `v2026.0105.0518`): leading zeros are stripped, because the app's version must be valid semver.

The publishing job refuses to go on unless the installers, the `.dmg` and `.zip` files for both architectures and the three `latest*.yml` files are there (by pattern); the `.blockmap` files are attached when the build made them. It creates the GitHub release as a draft (its notes are the version's entry in `CODEHARDEN-CHANGELOG.md`), attaches every file, the update files last, and only then publishes the release and marks it latest. A draft is invisible to installed apps.

## Rehearse

```sh
gh workflow run harden-release.yml --repo harperaa/codeharden --ref harden -f tag=v2026.0105.0518 -f dry-run=true
gh run watch --repo harperaa/codeharden
```

Or **Actions › Release CodeHarden › Run workflow**, on the branch `harden`, with **dry-run** ticked (the default). It builds on all three systems and checks everything a real run checks except the Developer ID: the macOS app is signed ad hoc. The installers stay artifacts of the run for 30 days (`desktop-windows-latest`, `desktop-macos-latest`, `desktop-ubuntu-latest`), and no release is created or changed. The tag must be one whose packaging the workflow knows: old tags (`v2026.1122.2240` and earlier) build an app that is still named CodeDen.

## How the macOS app is signed

The signing certificate is never in a job that runs the repository's code or its dependencies. Three jobs share the work:

1. **Build (macos-latest)** builds the app for both architectures, without a secret.
2. **Sign and notarize the macOS app** gets that app and one script, `scripts/harden/mac-sign.mjs`, which uses only Node.js and Apple's own tools. It checks nothing out and installs nothing. It imports the certificate into a keychain of its own, signs every executable inside the app from the inside out with the hardened runtime and the entitlements in `apps/desktop/build/entitlements.mac.plist`, has Apple notarize the app, staples the ticket, and removes the keychain.
3. **Pack the macOS installers** makes the `.dmg` and `.zip` files from the signed app, without a secret (`apps/desktop/scripts/harden-pack-signed.mjs`), then checks the app inside each of them (`apps/desktop/scripts/check-mac-signature.sh`). In a run that signed with the Developer ID, that check fails unless each app carries your Developer ID and Apple's ticket and Gatekeeper accepts it.

`scripts/harden/apple-developer-id-ca.pem` holds Apple's two public intermediate certificates for Developer ID, which a new keychain needs to build the chain. They are not secret.

## Approval by a person

This is optional. The normal way is `RELEASE_APPROVAL=none`: the workflow's automatic checks decide ([The environment](codeharden-release.md#the-environment)). A repository that wants a person to approve every release leaves that variable unset and sets this up:

1. **Required reviewers.** Settings › Environments › `release`: tick **Required reviewers**, add yourself, leave **Prevent self-review** off (with it on, the person who started a run can't approve it), and untick **Allow administrators to bypass configured protection rules**. Press **Save protection rules**. GitHub offers required reviewers for public repositories on every plan, and for private ones only on GitHub Enterprise.
2. **The release code's key**, as the environment secret `RELEASE_TOTP_SECRET` ([Setting up the key](#setting-up-the-key)).
3. **Rehearse** with a dry run: its job "Check the release" says that a real run asks for an approval, or warns what is missing.

A real run then waits twice, before "Sign and notarize the macOS app" and before "Publish on npm": GitHub asks again for a job in the environment that starts later. A run nobody reviews fails by itself after 30 days. **No agent approves, rejects or bypasses a review, and none sees the key or a code.**

**GitHub does not ask for a one-time code or a passkey at the moment you approve.** It relies on your signed-in session, and its API accepts an approval from a token of a required reviewer, which the `gh` command on your computer holds. That is what the release code adds: the code is on your phone, not in your sign-in.

## The release code

This section applies when a person approves releases ([Approval by a person](#approval-by-a-person)). A real run then signs and publishes only when the approval carries a second factor: the current six-digit code of an authenticator app, typed as the approval's comment. The key behind the codes is a secret of the environment `release`, `RELEASE_TOTP_SECRET`; the same key is in your authenticator app and nowhere else.

**The key is per repository.** Whoever owns a fork makes their own key for their own `release` environment. Nothing is shared with, or inherited from, CodeHarden's repository or the repository you forked: GitHub never copies secrets into a fork, and a key someone else made would let them type your codes. Without the key, a run that a person approved stops after the approval.

**What is checked.** The first step of each job in the environment ("Sign and notarize the macOS app" and "Publish on npm"), before anything else, reads the run's review history from GitHub and runs `scripts/harden/release-code.mjs` (from the commit the run's workflow came from, so an older tag doesn't matter). It passes only when:

1. the run has an approval of the environment `release` by the repository's owner (the account that owns the repository; logins compared without regard to case), and
2. that approval's comment, with spaces at either end removed, is exactly six digits, and
3. it is the code of `RELEASE_TOTP_SECRET` (time-based, RFC 6238: SHA-1, 30-second steps, six digits) for the moment the job checks it, up to four steps (two minutes) before it or one step after it. GitHub's review history records no time for a review, so the job's own time is used, and the steps before it leave room for a runner that takes a moment to start.

You approve each of the two jobs when it waits, each time with the code your app shows then. The check prints only whether it passed and who approved, never the key, the code expected or the comment. If the secret is missing or empty, the run stops there (it never goes on without the check). A repository with `RELEASE_APPROVAL=none` whose run nobody approved has no comment to check, so it goes on; any approval that does exist must carry the code.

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

5. **Check** that the secret is there: `scripts/harden/setup-fork.sh` looks for it by name in its "Releases" section (it never reads or prints a value), or `gh secret list --env release --repo <owner>/<repo>`. A dry run can't see an environment's secrets and only reminds you of the code.

Make sure the owner's account is listed by name under **Required reviewers** (the dry run's "Check the release" job warns when it isn't), and keep **Prevent self-review** off.

### Approving a real run now

Start the run, open its page, press **Review deployments**, tick `release`, open your authenticator app and type the code it shows into the comment box, nothing else, then press **Approve and deploy**. Do it while the code is fresh; a code that changed a few seconds ago still passes. The job starts, checks the code within seconds and goes on. Do the same when the run waits for the second time, before npm.

**A wrong code, an old one, or no code** stops the job at its first step with *The approval comment is not a valid code: run the workflow again and type the current code when approving.* That job has signed or published nothing, and the jobs after it do not start. Choose **Re-run failed jobs**, which asks for a new approval, or start the workflow again for the same tag; type a fresh code there too. An approval by someone other than the owner stops the same way and names who approved.

**What others can see.** The comment is stored with the review: GitHub's review history for a run is readable by anyone who can read the repository, so on a public repository the code you typed is public once you approve. A code is worth nothing after its window, a few minutes at most.

### Replacing a lost key

If your phone is lost or the key may be known to someone, make a new one: steps 1 to 3 again, storing the new key under the same name `RELEASE_TOTP_SECRET` (it replaces the old one; GitHub never shows the old value), then delete the old entry from your authenticator app. Only someone who may edit the environment's settings (an administrator of the repository) can do this; nobody can read the old key back.

### What the release code does not do

- **It doesn't stop someone who administers the repository.** A token with admin rights on the repository (the `gh` sign-in of its owner has them) can also replace `RELEASE_TOTP_SECRET` with a key of its own, change the environment, set `RELEASE_APPROVAL` or change the workflow on `harden`. What it can't do any more is approve a run with one quiet API call: getting past the code takes a change to the repository's settings, which GitHub records in the repository's history and the secret's "updated" date.
- **A code can be used twice inside its window.** The check holds no state: if someone could read the code from your approval (it is public on a public repository) and approve another run within the same couple of minutes, that run would pass too. Two runs can't overlap (the workflow runs one release at a time), but the next one may start inside that window.
- **The approver is the repository's owner account.** In a repository an organization owns, that owner is the organization, which can't approve a run, so a real run can't pass the check there. Such a fork needs a change to the check first (a named approver, as `SYNC_WAIVER_APPROVERS` is for waivers).
- **It trusts the job's clock and GitHub's record of the review.** A runner whose clock is far off would refuse good codes; GitHub's hosted runners keep their clocks synchronised.

If the check wrongly refuses a correct code, don't take it out by hand: report it, and the fix goes through a pull request into `harden` like any other change to this workflow.

## What each run starts

Every job that packs installers starts what it built, before the installers are uploaded: a dry run and a real run alike. Each start uses a new, empty home in a temporary folder, a random port, the Fake provider and no window (`--hidden`), with the update check, GitHub sync and built-in providers off, so the app makes no network use beyond its own server on 127.0.0.1. Within a limit, the app must start its server, which must answer `/api/health`, and a runner that is alive; then it must stop. On Linux and Windows the server must also answer `/api/settings` with the new home's install token (`/api/health` needs no token); the macOS check (`check-mac-signature.sh`, read from the tag being built) asks `/api/health` only. A start that fails, a missing answer, a dead runner or a hang fails the job. On Linux and Windows the job summary shows the app's output and the tails of its logs; on macOS they are in the step log of "Check the macOS signatures".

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

In a real run one job, "Sign and notarize the macOS app", is given the signing secrets, from the environment `release`: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. All five are needed: with only some of them the job stops and names the missing ones, and with none of them it stops too, unless `SIGNED_INSTALLERS` is `none`. No other job, and no dry run, is given any of them.

The workflow does not sign the Windows installer. That needs a certificate from a certificate authority and a signing job of its own, without the repository's code, like the one for macOS.

## Signing with an Apple Developer ID

You do these steps yourself, signed in to your Apple account and to GitHub. **The secrets are entered by you in the settings of the environment `release`** ([The environment](codeharden-release.md#the-environment) sets it up). **No agent ever sees, creates or handles them**, and they are never printed by the workflow.

1. **Create the certificate.** On your Mac open **Keychain Access › Certificate Assistant › Request a Certificate From a Certificate Authority**, enter your email and name, and choose **Saved to disk**. At [developer.apple.com/account](https://developer.apple.com/account) go to **Certificates, IDs & Profiles › Certificates › +**, choose **Developer ID Application** (not "Developer ID Installer", and not "Apple Development"), upload the request file, download the certificate and double-click it so it lands in your login keychain. Only the account holder of the developer team can create this kind.

2. **Export it as a `.p12`.** In Keychain Access, under **My Certificates**, find "Developer ID Application: <your name> (<team id>)". It must show a private key under it when expanded. Right-click it, **Export**, file format **Personal Information Exchange (.p12)**, and set a strong password you will use nowhere else.

3. **Turn it into text**, straight to the clipboard, so the file's content never appears in a terminal:

   ```sh
   base64 -i DeveloperID.p12 | pbcopy
   ```

4. **Make an app-specific password** for notarization: [account.apple.com](https://account.apple.com) › **Sign-In and Security › App-Specific Passwords › +**. It looks like `abcd-efgh-ijkl-mnop`. This is not your Apple account password.

5. **Add the five secrets** at **github.com/harperaa/codeharden › Settings › Environments › `release` › Environment secrets › Add environment secret** (not as repository secrets: a workflow on any branch can read those):

   | Secret | Value |
   |---|---|
   | `CSC_LINK` | The base64 text from step 3 |
   | `CSC_KEY_PASSWORD` | The password you set when exporting the `.p12` (step 2) |
   | `APPLE_ID` | The email address of your Apple developer account |
   | `APPLE_APP_SPECIFIC_PASSWORD` | The app-specific password from step 4 |
   | `APPLE_TEAM_ID` | The ten-character team id: developer.apple.com/account › **Membership details**, or the part in brackets in the certificate's name |

   Then delete the `.p12` file from your disk (the certificate stays in your keychain), and clear the clipboard by copying something else.

6. **Release** ([Releasing CodeHarden](codeharden-release.md)). Apple's notarization is waited for inside the signing job and can be slow, most of all for an app Apple has not seen before: the first signed build here spent 46 minutes in it, so the job is allowed two hours. Nothing is published unless the signature check at the end passes.

**What changes for people using the app:**

- It opens on first launch without the "can't verify the developer" warning and without **Open Anyway**.
- It updates itself, like the Windows and Linux apps, and **Settings › About** no longer says that this macOS build can't update itself. The app decides this by looking at its own signature each time it starts (`macSigned` in `apps/desktop/src/main/system.ts`: a "Developer ID Application" authority), so nothing else needs to be switched on.
- **Someone on an earlier, unsigned build installs the signed one by hand, once:** an unsigned app can't replace itself, so they download the new `.dmg` from the release page and drag it over the old app. From then on it updates itself. Their data is untouched.

**Keep in mind:** a Developer ID certificate is valid for five years, and apps signed with it keep working after it expires, but new builds need a new one. If the secrets are ever exposed, revoke the certificate at developer.apple.com and the app-specific password at account.apple.com, then make new ones.

## Good to know

- **It never starts by itself.** The workflow has no `push` or schedule trigger: `scripts/harden/release.sh --publish` or a person starts it. Upstream's Release workflow stays disabled: it reacts to every `v*.*.*` tag, which CodeHarden's tags match.
- **Installed apps** read the latest *published* release. A release with no installers is "up to date" to them, quietly.
- **Sync pull requests.** The workflow file, `apps/desktop/scripts/` and `apps/desktop/electron-builder.config.mjs` are protected paths of the "Upstream sync merge" workflow (`PROTECTED_PATHS`): no workflow merges a sync, and `scripts/harden/sync-merge.sh` refuses one that changes a protected path unless the owner said yes to that head after the second review named the paths (`--owner-reviewed`), and the sync rule holds ([The 48-hour quarantine](codeharden-sync-cooldown.md)). The quarantine report and waiver workflows are protected the same way.
- **A fork's own app.** In a fork the installers are the fork's: named after its `PACKAGE_NAME` repository variable (and the optional `PRODUCT_NAME`, `APP_ID`, `DEFAULT_PORT`), updating from the fork's own releases. The workflow refuses to run in another repository until `PACKAGE_NAME` is set. A fork's real run needs its own `release` environment; without a certificate it sets `SIGNED_INSTALLERS=none` ([Repository variables](codeharden-release.md#repository-variables)).
- **Build one yourself:** `pnpm desktop:dist` makes the installers for the system you are on, in `apps/desktop/release/`.
- **Installers are a release, also on your own computer.** Every packaging run that makes installers (`pnpm desktop:dist`, and this workflow with or without `dry-run`) sets `HARDEN_RELEASE_PACK=1` for itself (`apps/desktop/scripts/package.mjs`; the rule is in `scripts/harden/channel-define.mjs`). In a checkout whose `origin` is not CodeHarden's repository it then stops until `PACKAGE_NAME` is set (and `RELEASE_REPOSITORY`, when the checkout has no GitHub `origin`), instead of packing the fork's app with CodeHarden's update channel. A dry run is strict too, because it rehearses the release. The unpacked app (`pnpm desktop:build`), `pnpm desktop:dev` and the tests only warn. The check reads the variables at packaging time: build and package with the same ones, as `pnpm desktop:dist` and the workflow do.
