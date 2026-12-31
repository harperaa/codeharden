# Releasing CodeHarden

One command makes a release and publishes it to the end: the release commit and tag, the npm package, the desktop installers and the GitHub release. The owner decides that there is a release; after that nothing waits for a person. In place of an approval per release, the workflow checks by itself that the release is what it should be, before any job can sign or publish. Those checks are not a person looking at the code: read [what it does not check](#what-it-does-not-check) before you set it up.

- `scripts/harden/release.sh --publish` makes the release and starts the workflow.
- The "Release CodeHarden" workflow (`.github/workflows/harden-release.yml`) does the rest.

It needs a [one-time setup](#set-it-up-once) on npmjs.com and GitHub.

## Every time

1. **See what would be released**, on a clean, up-to-date `harden`:

   ```sh
   scripts/harden/release.sh --dry-run
   ```

   It prints the version, the tag, the changelog entry (every upstream change and every change of our own since the last release) and the sync rule's verdict ([The 48-hour quarantine](codeharden-sync-cooldown.md)).

2. **Release:**

   ```sh
   scripts/harden/release.sh --publish
   ```

   It writes the version files, commits, tags, pushes the commit and the tag in one atomic push, starts the workflow for that tag and prints where to watch it.

3. **Look at the result.** The run is called `Release v<VERSION> (sign and publish)`. It is done when its last job, "Verify what was published", is green: npm's `latest` is the new version, it installs and starts with `npx`, and GitHub's latest release is this one.

**Who may start a release.** The procedure asks the owner to name the release when they want one, such as "release it" or "release what is on harden now", because a published version can't be replaced. An agent whose owner only said to carry the work through ("go ahead", "finish it") asks once, for that release, before step 2. The owner's words for the release cover all of its steps: npm, the installers and the GitHub release. This is an instruction, not a lock: the app counts "go ahead" and "finish it" as covering a release too ([Owner grants](codeharden-owner-grants.md#what-your-words-give)), and neither the script nor the workflow can tell who asked ([What it does not check](#what-it-does-not-check)).

`release.sh --push` makes and pushes the release and publishes nothing. `release.sh --publish` afterwards publishes that release; it does not make a second one.

## What the workflow does

| Job | What it does | Secrets | Runs the repository's code | May write |
|---|---|---|---|---|
| Check the release | The [automatic checks](#what-is-checked-before-anything-is-signed-or-published) except the test runs | none | no | nothing |
| Wait for the tests of this code | Waits for CI, CodeQL and the end-to-end run; starts the last one when it hasn't run | none | no | starts that run |
| Unit tests (three machines) | Runs `pnpm test` on the released commit, split in three | none | yes | nothing |
| Pack the npm package | Builds, packs and checks the package, and starts it with `npx` | none | yes | nothing |
| Build (three systems) | Builds the desktop app; on Windows and Linux also the installers, which it starts | none | yes | nothing |
| Sign and notarize the macOS app | Signs with the Developer ID and has Apple notarize it | the Developer ID | no | nothing |
| Pack the macOS installers | Makes the `.dmg` and `.zip` files from the signed app and checks the signatures | none | yes | nothing |
| Check the lists of installers | Stops when the list of a system's files and their SHA-256 is empty, malformed or incomplete, before anything is published | none | no | nothing |
| Publish on npm | Checks that the package is the one packed above, then publishes it with provenance | none: npm trusts this job | no | the npm package |
| Attach the installers and publish the release | Stops when a newer release is out; creates the GitHub release as a draft, attaches the files, publishes it last | none | no | the GitHub release |
| Verify what was published | What a person gets now, from the public registry and release page: the package installs and starts and has its provenance, and every installer is the one the update files name | none | yes | nothing |

"No" in the third column means that the job checks nothing out: it runs only what is in the workflow file and, where it needs one, a single script without dependencies, read from the commit of `harden` the run was started on. The jobs that sign or publish are all of that kind.

A **dry run** builds and checks everything, signs the macOS app ad hoc, and publishes nothing. It uses no environment and reads no secret:

```sh
gh workflow run harden-release.yml --repo harperaa/codeharden --ref harden -f tag=v2026.0105.0518 -f dry-run=true
```

Its first job also reports where a real run would stop. It can't tell whether npm trusts the workflow or whether the signing secrets are there: only a real run finds that out.

## What is checked before anything is signed or published

No job that signs or publishes starts unless all of this holds:

- **The run was started on `harden`.** The environment `release` enforces it: GitHub gives its secrets, and npm its trust, only to a job in that environment, and the environment admits only `harden`. The first job checks that the environment exists and has exactly that rule.
- **The tag is a release of `harden`:** its commit is on `harden`, and `VERSION` there is the tag's.
- **The version is new:** npm and GitHub don't both have it, and npm has nothing newer.
- **The code was tested.** CI, CodeQL and the end-to-end run succeeded on the tag's commit. A release commit changes only `VERSION`, `CODEHARDEN-CHANGELOG.md` and `state/upstream-base`; when that is so, runs on its parent count. An end-to-end run that hasn't happened is started and waited for. A failed one stops the release. When GitHub can't be asked, the check tries again a few times and then stops; it never goes on without an answer.
- **The unit tests pass on the tag's commit.** The workflow runs them itself, because CI runs them on pull requests only.
- **Everything built, and the built apps and the package started.**

Each later job builds, or publishes, exactly the commit the first one checked. A tag that is moved while the run goes on stops it. What one job hands to the next is checked too: the npm package by its SHA-512, the macOS app and every installer by its SHA-256, and only files with the names this version's installers have are attached.

## When something stops

Run the same command again: `scripts/harden/release.sh --publish`. It goes on where things stand:

| What happened | What it does |
|---|---|
| The release was made here but not pushed | Takes it back and makes it anew, with every check |
| It is pushed, and no run was started | Starts the run |
| The run is under way, or done | Says so, and changes nothing |
| The run failed | Runs its failed jobs again (GitHub allows that for 30 days) |
| Nothing was merged since the last release | Says that there is nothing to release (`--rebuild` makes one all the same) |

Nothing is published twice. npm is asked before a publish, and again when a publish reports a failure. A GitHub release that is already published keeps the files it has and gets only the missing ones. "Re-run failed jobs" on the run's page does the same, a failed part of the unit tests included; what the finished jobs built is kept for the same 30 days.

An older release is never made the latest again. When a newer one is out, a run that is continued for the older one stops: npm refuses the older version, and the job that publishes the GitHub release stops before it creates or attaches anything.

Two things the workflow can't prevent, so don't do them:

- **Don't re-run an old "Desktop installers" run once a newer release is out.** Those runs are from before this workflow. A re-run uses the workflow file of its own time, which lacks this check, and could make the old release the latest again.
- **Don't run `scripts/harden/publish.sh` while a release is running.** Both would publish to npm at the same time. Wait until the run has ended, or cancel it first.

If the fault is in the released code, fix it on `harden` and make a new release. A version on npm can't be replaced; mark a bad one with `npm deprecate`.

If the workflow can't be used, npm can still be published by hand: [Publishing to npm by hand](codeharden-npm-release.md).

## Set it up, once

The owner does these steps, signed in to npm and GitHub. An agent never creates or changes the environment, its secrets or npm's settings on its own.

### npm trusts the workflow

npm accepts a publish from this workflow without a token, a password or a one-time code, because GitHub vouches for where it comes from (Trusted Publishing, OpenID Connect). There is no npm token anywhere.

On npmjs.com: the package **codeharden › Settings › Trusted Publisher › GitHub Actions**. Enter exactly this; npm compares capitals too, and does not check the values when you save:

| Field | Value |
|---|---|
| Organization or user | `harperaa` |
| Repository | `codeharden` |
| Workflow filename | `harden-release.yml` |
| Environment name | `release` |
| Allowed actions | tick `npm publish` |

- **Do it right before the first release.** A new entry must publish successfully within two days. Otherwise it expires: it stays in the list, but can no longer be used or edited. Then delete the expired entry and add it again.
- `npm publish` must be ticked, because the workflow publishes directly and its later jobs expect the version to be live. An entry without it allows only `npm stage publish`, which leaves each version waiting for your approval with your second factor. That is [a stricter way](#an-approval-on-npm-for-each-version) this workflow isn't built for yet.
- An entry can't be edited: delete it and add it again. Renaming the workflow file or the environment stops publishing until you do.
- After the first release from the workflow has worked, you can set **Settings › Publishing access** to "Require two-factor authentication and disallow tokens". It doesn't affect the workflow, and publishing by hand still works with your second factor.

npm shows where each version was built (its provenance). It names the commit the run was started on, which is the release commit when `release.sh --publish` started it right after the push.

### The environment

The environment `release` (Settings › Environments) holds the signing secrets, and npm trusts only jobs in it. It needs:

1. **Only `harden` may use it.** Under **Deployment branches and tags** choose **Selected branches and tags**, with one rule: the branch `harden`. This rule is what keeps a workflow on another branch away from the signing certificate and from npm. The workflow refuses a real run when it is missing or when there is a second one.
2. **The macOS signing secrets**, as environment secrets and not as repository secrets ([Signing with an Apple Developer ID](codeharden-desktop-release.md#signing-with-an-apple-developer-id)).
3. **No required reviewers**, and the repository variable `RELEASE_APPROVAL` set to `none`. This is the normal way: the checks above decide.

The commands for step 3, for an environment that has a reviewer now. They leave the secrets and the branch rule as they are:

```sh
gh variable set RELEASE_APPROVAL --repo harperaa/codeharden --body none
gh api --method PUT repos/harperaa/codeharden/environments/release -F wait_timer=0 -F prevent_self_review=false -F reviewers=null -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
```

Then look at the result. The first must show no `required_reviewers` rule, the second exactly one policy, `harden`:

```sh
gh api repos/harperaa/codeharden/environments/release
gh api repos/harperaa/codeharden/environments/release/deployment-branch-policies
```

### Release tags stay where they are

A ruleset on the tags `v*`: nobody can move or delete one, and nobody may bypass it, the owner included. Creating a tag stays allowed, which is all a release does: `release.sh` pushes a new tag once and never moves or deletes one that was pushed. The ruleset is in `scripts/harden/release-tags-ruleset.json`; run this once, from a checkout of `harden`:

```sh
gh api --method POST repos/harperaa/codeharden/rulesets --input scripts/harden/release-tags-ruleset.json
```

Then look at the result. The new ruleset "Release tags stay" must have the target `tag` and the enforcement `active`:

```sh
gh api repos/harperaa/codeharden/rulesets
```

To remove a tag that was pushed by mistake, the owner switches the ruleset off first (Settings › Rules › Rulesets), and on again afterwards.

### With a person's approval

A repository that wants a person to approve each release leaves `RELEASE_APPROVAL` unset and gives the environment required reviewers. A real run then waits twice, before it signs and before it publishes on npm, and each approval must be the repository owner's, with the current code of an authenticator app as its comment. [The release code](codeharden-desktop-release.md#the-release-code) has the setup. To go back to it, unset the variable and add the reviewer again; the secret `RELEASE_TOTP_SECRET` can stay in the environment meanwhile.

This brings back GitHub's approval only, not npm's second factor: npm goes on accepting what the workflow publishes. To have npm ask you for each version as before, delete the trusted publisher on npmjs.com, or replace it with one that doesn't allow `npm publish`. The workflow can't publish on npm then, and [publishing by hand](codeharden-npm-release.md) is the way.

### An approval on npm for each version

npm has a way in between: a trusted publisher that allows only `npm stage publish`. The workflow would then hand each version to npm, and nobody could install it until you approve it on npmjs.com with your second factor. No sign-in on GitHub can stand in for that. The workflow isn't built for it: its npm job runs `npm publish`, and the jobs after it expect the version to be live. Choosing it needs a change to the workflow first.

### Repository variables

| Variable | Unset | Other values |
|---|---|---|
| `RELEASE_APPROVAL` | `required`: a real run stops unless the environment has required reviewers | `none`: the automatic checks decide (CodeHarden's setting) |
| `SIGNED_INSTALLERS` | `macos`: a real run stops without the Developer ID secrets | `none`: publish a macOS app that is signed ad hoc, for a fork without a certificate |

A fork registers its own package, repository and owner with npm, needs `PACKAGE_NAME`, and must have CodeQL's default setup switched on (Settings › Advanced Security), since a release waits for its run.

## What it does not check

- **The sync rule is asked by `release.sh`, not by the workflow.** A tag made and pushed by hand goes around it ([Where it is enforced](codeharden-sync-cooldown.md#where-it-is-enforced)).
- **CodeQL counts as passed when its run succeeded.** Open alerts don't stop a release.
- **No person has to have looked at the code.** `harden` requires the check "CI result" and no review, and its rules don't bind administrators. The automatic checks say that the code was tested, not that anyone read it.
- **The owner's GitHub sign-in is enough to publish.** Whoever or whatever acts with it, an agent session or someone who got hold of it, can put code on `harden` and publish it on npm as the newest `codeharden`, which installed copies then update to. Without the trusted publisher that sign-in isn't enough: npm asks the owner for a second factor for each publish, outside GitHub. With the trusted publisher that question is gone. [An approval on npm for each version](#an-approval-on-npm-for-each-version) would bring it back.
- **Whoever administers the repository can change all of this:** the workflow on `harden`, the environment and the variables. The same is true of anything that acts with the owner's GitHub sign-in.
- **A published version can't be replaced.** A bad one can only be marked and followed by a newer one.
- **The Windows installer is not signed**; Windows warns once.
