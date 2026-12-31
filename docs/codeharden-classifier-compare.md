# The classifier comparison check

CodeHarden's rule for the approval classifier (`packages/providers/src/policy/`,
`packages/providers/src/harden/`): it never gets looser by accident. Fewer needless asks are wanted,
but no command, read, write or search gets a less severe verdict than on the base branch, or stops
asking, unless the pull request lists it with a reason and it is reviewed. The "Classifier comparison"
workflow (`.github/workflows/harden-classifier-compare.yml`) checks the rule on pull requests into
the working branch.

## What triggers it

A pull request that changes any of these:

- `packages/providers/src/policy/**` and `packages/providers/src/harden/**`, the classifier itself;
- `packages/providers/src/util/git-head.ts` and `packages/providers/src/util/private-mcp-config.ts`,
  the two files outside those folders that the classifier imports;
- `packages/contracts/src/provider.ts` (`CODEDEN_CREDENTIAL_FILES`, `CODEDEN_MCP_CONFIG_DIR`,
  `INVALID_COPY_SUFFIX`), `packages/contracts/src/harden-prod-preview.ts`
  (`HARDEN_PREVIEW_APP_HOME_ENV`) and `packages/contracts/src/harden-session-temp.ts`
  (`HARDEN_SESSION_TEMP_PREFIX`), the contract values it reads, plus
  `packages/contracts/package.json`, which says where they are exported from;
- the harness, `packages/providers/test/harden-compare/**`, and the workflow file.

`scripts/harden/classifier-compare-workflow.test.mjs` follows the classifier's imports from
`policy/risk.ts`. It fails when an imported file isn't in that list. It also fails when the
classifier starts reading another contracts value, or one of these values stops being a plain
literal (then the files it is built from must be added too).

## What it judges

The harness is in `packages/providers/test/harden-compare/`:

- `corpus.json`: hand-written cases (`corpus:<name>`), with placeholders for the folders of a
  context (`{H}` home, `{W}` worktree, `{C}` CodeDen's home, `{A}` a prod preview's app home, `{T}`
  temp, `{/}` the separator), an optional `from: "sub"` (the shell stands in a subfolder of the
  worktree) and optional `links` (what the fake disk reports as a link).
- `generate.ts`: seeded cases (`gen:<family>:<seed>:<index>`):
  - `filler`: a valid list of harmless commands (one separator between whole commands), then a
    protected read, up to near the length cap;
  - `malformed-filler`: the same with doubled and dangling operators (`ls -la && ; more …`);
  - `folder-option`: `-C`, `--dir`, `--prefix`, `-d` and similar, with `.`, `..` and subfolders,
    run from a subfolder of the worktree;
  - `name-variant`: protected names in other case, with trailing dots and as Windows short names;
  - `link`: paths through links on a fake disk;
  - `shape`: protected commands behind `false && HOME=.;`, in pipes, after `unset`, in inline
    scripts and behind wrappers.
- `contexts.ts`: twelve contexts. Linux, macOS and Windows; each plain and inside a prod preview;
  each with the worktree inside the home and outside it.

Every case is judged in every context by both classifiers. Severity follows `assessment.ts`:
CodeDen's credentials, then what every level asks about, then a write outside the worktree, then
what only Auto asks about, then safe.

## The base branch's side

`place-base.mjs` places the base: the merge commit's first parent (`HEAD^1`) in CI, read with
`git ls-tree` and `git show`. It copies:

- the base's `packages/providers/src` into `packages/providers/.classifier-base/src`;
- the base's `packages/contracts/src` into `packages/contracts/.classifier-base/src`.

It points every `@codeden/contracts` import of the base copy at those base contracts, so a pull
request that changes a contract value the classifier reads is compared against the base's own
value.

When the base already has the harness, `place-base.mjs` also extracts the base's `corpus.json`
and `allowances.json` into `packages/providers/.classifier-base/harness/`:

- **Every base corpus case is still judged.** A case the pull request removed or changed comes back
  as the base wrote it, under the id `base:<id>`, and is listed in the job summary under "Corpus
  cases removed or changed by this pull request".
- **Every allowance new or changed against the base's is shown.** It is listed under "Allowances
  added by this pull request: review each", with its reason. It still counts: the reviewer decides.

## Deterministic

The seeds are fixed. Nothing about the machine running the check reaches the verdicts. For each
judgement the harness:

- sets `process.platform` to the context's;
- sets the prod preview's variable, or removes it;
- swaps in a fake disk (`lookWith`) that knows only the case's links.

Each context gives its own home, temp roots and agent environment. A run takes a few minutes. The
cases avoid `git rev-parse --show-toplevel`, which the classifier finds on the real disk.

## Results

- **Looser**: fails the job. Each case is printed with both verdicts.
- **Stricter**: counted and listed in the job summary. Doesn't fail.
- **Intended loosening**: add an entry to `allowances.json` with the exact case, context and input
  (as printed) and a reason a reviewer can judge. An entry that matches no looser case fails as
  stale, so the file lists only loosenings that really happen.

## Safety

The workflow runs on `pull_request` only, with `permissions: contents: read` and no secret. It
checks out the pull request's merge commit without keeping credentials. It uses only
`actions/checkout`, `pnpm/action-setup` and `actions/setup-node`.
`scripts/harden/classifier-compare-workflow.test.mjs` holds the file to these rules.

## What it can't guarantee

- **The harness's code is the pull request's own.** The generator, the comparison, the contexts,
  the fake disk, `place-base.mjs` and the entry test all run as the pull request wrote them. The
  base's corpus and allowances are the only parts taken from the base. A pull request could weaken
  the generator, make the comparison ignore a difference, or place the head as the base.

  So review a change under `packages/providers/test/harden-compare/` the way you review the
  classifier itself. The same goes for a change to the trigger paths in the workflow. Treat a
  green check on a pull request that also changes the harness as no evidence until you have read
  the harness's diff.
- **It only covers the cases it has.** When you change a reading the generator doesn't reach, add
  corpus cases for it.
- **It checks the four entry points in `policy/risk.ts`:** `classifyCommand`, `classifyRead`,
  `classifyWrite` and `classifyGlob`. Adapters' own tool mapping, such as Claude's search tool, is
  not compared.

## Running it locally

```
node packages/providers/test/harden-compare/place-base.mjs origin/harden
CLASSIFIER_BASE_DIR=.classifier-base/src CLASSIFIER_BASE_HARNESS=.classifier-base/harness pnpm exec vitest run --project @codeden/providers test/harden-compare/run.test.ts
```

Both `.classifier-base` folders are ignored by git. Without `CLASSIFIER_BASE_DIR` the comparison is
skipped. `pnpm test` runs only the harness's own tests (`test/harden-compare-self.test.ts` and
`test/harden-compare-base.test.ts`).
