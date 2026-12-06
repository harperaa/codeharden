# The classifier comparison check

CodeHarden's rule for the approval classifier (`packages/providers/src/policy/`,
`packages/providers/src/harden/`): a change may only add asks. No command, read, write or search may
get a less severe verdict than on the base branch, or stop asking. The "Classifier comparison"
workflow (`.github/workflows/harden-classifier-compare.yml`) checks the rule on every pull request
into the working branch that changes those folders or the harness.

## What it judges

The harness is in `packages/providers/test/harden-compare/`:

- `corpus.json`: hand-written cases (`corpus:<name>`), with placeholders for the folders of a
  context (`{H}` home, `{W}` worktree, `{C}` CodeDen's home, `{A}` a prod preview's app home, `{T}`
  temp, `{/}` the separator), an optional `from: "sub"` (the shell stands in a subfolder of the
  worktree) and optional `links` (what the fake disk reports as a link).
- `generate.ts`: seeded cases (`gen:<family>:<seed>:<index>`):
  - `filler`: a long run of harmless commands, then a protected read, up to near the length cap;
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

## Deterministic

The seeds are fixed. Nothing about the machine running the check reaches the verdicts. For each
judgement the harness sets `process.platform` to the context's, sets the prod preview's variable
or removes it, and swaps in a fake disk (`lookWith`) that knows only the case's links. Each
context gives its own home, temp roots and agent environment. A run takes a few minutes. The
cases avoid `git rev-parse --show-toplevel`, which the classifier finds on the real disk.

## Results

- **Looser**: fails the job. Each case is printed with both verdicts.
- **Stricter**: counted and listed in the job summary. Doesn't fail.
- **Intended loosening**: add an entry to `allowances.json` with the exact case, context and input
  (as printed) and a reason a reviewer can judge. An entry that matches no looser case fails as
  stale, so the file lists only loosenings that really happen. Changing it is part of the pull
  request's diff.

## Safety

The workflow runs on `pull_request` only, with `permissions: contents: read` and no secret. It
checks out the pull request's merge commit without keeping credentials, and takes the base
branch's `packages/providers/src` from that commit's first parent (`git archive HEAD^1`). It uses
only `actions/checkout`, `pnpm/action-setup` and `actions/setup-node`.
`scripts/harden/classifier-compare-workflow.test.mjs` holds the file to these rules.

## Limits

- The base copy is compiled inside the head's checkout, against the head's `@codeden/contracts`.
  A pull request that changes contract types the classifier uses may need the base copy adjusted
  by hand.
- The check only covers the cases it has. When you change a reading the generator doesn't reach,
  add corpus cases for it.
- It checks the four entry points in `policy/risk.ts`: `classifyCommand`, `classifyRead`,
  `classifyWrite` and `classifyGlob`. Adapters' own tool mapping, such as Claude's search tool,
  is not compared.

## Running it locally

```
mkdir -p packages/providers/.classifier-base
git archive origin/harden packages/providers/src | tar -x -C packages/providers/.classifier-base --strip-components=2
CLASSIFIER_BASE_DIR=.classifier-base/src pnpm exec vitest run --project @codeden/providers test/harden-compare/run.test.ts
```

The folder is ignored by git. Without `CLASSIFIER_BASE_DIR` the comparison is skipped, and
`pnpm test` runs only the harness's own test (`test/harden-compare-self.test.ts`).
