#!/usr/bin/env bash
# Cut a CodeHarden release in the current checkout: one commit
# `release: <version> (upstream <sha>)`, tagged `v<version>`, that writes
#
#   VERSION                  `YYYY.MMDD.HHMM`, the release time in America/New_York
#   CODEHARDEN-CHANGELOG.md  a new entry on top: the upstream commit subjects merged since the
#                            last release, and this fork's own since then (no merge commits)
#   state/upstream-base      the upstream commit this branch now contains, where the next
#                            release's upstream section starts
#
# No workflow runs it, and no workflow merges a sync: a maintainer runs it after a merge, a
# sync's (merged on the owner's yes with scripts/harden/sync-merge.sh) or our own, or an agent
# the owner asked for that release.
#
#   scripts/harden/release.sh             commit and tag locally, push nothing
#   scripts/harden/release.sh --dry-run   print what it would write, change nothing
#   scripts/harden/release.sh --push      also push the commit and the tag, in one atomic push
#   scripts/harden/release.sh --publish   also push, and start the workflow that publishes the
#                                         release to the end: npm, the installers, the GitHub
#                                         release (.github/workflows/harden-release.yml)
#
# Run again after it stopped, --push and --publish go on where they were. A release that was
# made here but never pushed is taken back and made anew, with every check; one that is pushed
# is not made twice; and --publish looks for the workflow's run first: one that is under way or
# done is only reported, one that failed goes on with its failed jobs. When nothing was merged
# since the last release there is nothing to release; --rebuild makes one all the same.
#
# It refuses to run when the tag already exists (here or on the remote), when tracked files
# have changes, or when the upstream base would move backwards. It never forces a push and
# never moves a tag. Plain bash, also on macOS's bash 3.2.
#
# Where the last release was is not read from the working tree: it is the newest release tag
# the remote has (this checkout's own tags when there is no remote) whose commit is on this
# branch's own line, and the upstream base is the one that release's commit wrote. The script
# refuses when VERSION or state/upstream-base have been changed since.
#
# The quarantine. Upstream changes ship only when they were approved and their upstream
# commit had been on upstream's branch for 48 hours when they were merged
# (scripts/harden/sync-cooldown.sh has the rule). Before every release the script asks GitHub
# (with `gh`) about what was merged since the last one: the pull request behind each step on
# which upstream commits arrived, at the moment it was merged, and every pull request that was
# squashed or rebased, and GitHub's record of upstream's branch for when each upstream commit
# arrived there. It refuses when one did not meet the rule, when upstream commits arrived
# without a pull request, or when GitHub can't be asked. The only way around is the owner's
# waiver (the "Waive sync quarantine" workflow); the release then says so, in its output and
# in the changelog entry. `--dry-run` gives the same verdict and the same exit status.
set -euo pipefail

REMOTE="${RELEASE_REMOTE:-origin}"
script_dir=$(cd "$(dirname "$0")" && pwd)
CHANGELOG_FILE="${CHANGELOG_FILE:-CODEHARDEN-CHANGELOG.md}"
CHANGELOG_TITLE="${CHANGELOG_TITLE:-# CodeHarden releases}"
BASE_FILE="${BASE_FILE:-state/upstream-base}"
RELEASE_TZ="${RELEASE_TZ:-America/New_York}"

dry_run=0
push=0
publish=0
rebuild=0
upstream_ref=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry_run=1 ;;
    --push) push=1 ;;
    --publish) push=1; publish=1 ;;
    --rebuild) rebuild=1 ;;
    # A ref that already holds upstream's branch, instead of fetching it. It is checked
    # against the upstream itself, so it saves the fetch and nothing else.
    --upstream-ref) upstream_ref="${2:-}"; shift ;;
    -h | --help) sed -n '2,46p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "release: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

die() {
  echo "release: $*" >&2
  exit 1
}

cd "$(git rev-parse --show-toplevel 2> /dev/null)" || die "run this inside the repository"

# Which upstream this fork follows and which branch is released: the repository variables
# UPSTREAM_REPO, UPSTREAM_BRANCH and HARDEN_BRANCH (scripts/harden/fork-config.sh has the
# order they are looked up in, and CodeHarden's defaults).
FORK_CONFIG_WHO="release"
FORK_CONFIG_REMOTE="$REMOTE"
# shellcheck source=scripts/harden/fork-config.sh
. "${script_dir}/fork-config.sh"
fork_config_resolve UPSTREAM_REPO UPSTREAM_BRANCH HARDEN_BRANCH
UPSTREAM_URL="${UPSTREAM_URL:-https://github.com/${UPSTREAM_REPO}}"
UPSTREAM_NAME="${UPSTREAM_NAME:-$UPSTREAM_REPO}"
TARGET_BRANCH="${TARGET_BRANCH:-$HARDEN_BRANCH}"
# The changelog heading for this fork's own commits: the repository's name.
OWN_NAME="${OWN_NAME:-$(fork_lower "${FORK_REPO#*/}")}"
OWN_NAME="${OWN_NAME:-codeharden}"

for f in VERSION "$CHANGELOG_FILE" "$BASE_FILE"; do
  [ -f "$f" ] || die "this checkout has no $f; can't make a release"
done
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  die "tracked files have changes; commit or discard them first"
fi
if [ "$(head -n 1 "$CHANGELOG_FILE")" != "$CHANGELOG_TITLE" ]; then
  die "$CHANGELOG_FILE doesn't start with '$CHANGELOG_TITLE'"
fi

# Starts the workflow that publishes a tag, or goes on with the run it has.
RELEASE_WORKFLOW="harden-release.yml"
start_workflow() {
  local tag="$1" repo="${FORK_REPO:-${GITHUB_REPOSITORY:-}}" runs id status conclusion commit url
  [ -n "$repo" ] || die "can't tell which GitHub repository to start ${RELEASE_WORKFLOW} in"
  # The run's title, as the workflow writes it; a dry run's ends otherwise.
  runs=$(gh run list --repo "$repo" --workflow "$RELEASE_WORKFLOW" --limit 100 \
    --json databaseId,displayTitle,status,conclusion,headSha,url \
    --jq ".[] | select(.displayTitle == \"Release ${tag} (sign and publish)\") | \"\\(.databaseId) \\(.status) \\(if (.conclusion // \"\") == \"\" then \"-\" else .conclusion end) \\(.headSha) \\(.url)\"") \
    || die "couldn't list the runs of ${RELEASE_WORKFLOW}. ${tag} is pushed; run this again to publish it."
  read -r id status conclusion commit url <<< "$(printf '%s\n' "$runs" | head -n 1)"
  if [ -n "$id" ] && [ "$status" != "completed" ]; then
    echo "The workflow is publishing ${tag} already: ${url}"
    return
  fi
  if [ -n "$id" ] && [ "$conclusion" = "success" ]; then
    echo "${tag} is published: ${url}"
    return
  fi
  # A failed run goes on with its failed jobs, and keeps what the others built. When the branch
  # has moved since, perhaps to repair the workflow itself, a new run takes it as it is now.
  if [ -n "$id" ] && [ "$commit" = "$(remote_tip)" ] && gh run rerun "$id" --repo "$repo" --failed; then
    echo "The workflow goes on with ${tag} where it failed: ${url}"
    return
  fi
  gh workflow run "$RELEASE_WORKFLOW" --repo "$repo" --ref "$TARGET_BRANCH" -f "tag=${tag}" -f dry-run=false \
    || die "couldn't start ${RELEASE_WORKFLOW}. ${tag} is pushed; run this again to publish it."
  echo "Started the workflow that publishes ${tag}: https://github.com/${repo}/actions/workflows/${RELEASE_WORKFLOW}"
}

# Where the released branch is on the remote.
remote_tip() {
  git ls-remote "$REMOTE" "refs/heads/${TARGET_BRANCH}" | cut -f 1
}

if [ "$push" = 1 ]; then
  git remote get-url "$REMOTE" > /dev/null 2>&1 || die "there is no remote named ${REMOTE} to push to"
fi
# Whether the checked-out commit is a release already: its tag, here or on the remote, names it.
head=$(git rev-parse HEAD)
here_tag="v$(tr -d '[:space:]' < VERSION)"
tag_here=$(git rev-parse --verify --quiet "refs/tags/${here_tag}^{commit}") || tag_here=""
tag_there=""
has_remote=0
if git remote get-url "$REMOTE" > /dev/null 2>&1; then
  has_remote=1
  # An annotated tag's second line, the one that ends in ^{}, names its commit.
  tag_there=$(git ls-remote --tags "$REMOTE" "refs/tags/${here_tag}" "refs/tags/${here_tag}^{}" | tail -n 1 | cut -f 1) \
    || die "couldn't read the release tags of ${REMOTE}"
fi
if [ "$rebuild" = 0 ]; then
  if [ "$tag_there" = "$head" ] || { [ "$has_remote" = 0 ] && [ "$tag_here" = "$head" ]; }; then
    echo "This is the release ${here_tag} already, and nothing was merged since. (--rebuild makes another release of the same code.)"
    if [ "$publish" = 1 ] && [ "$dry_run" = 0 ]; then start_workflow "$here_tag"; fi
    exit 0
  fi
fi
# A release that was made here and never reached the remote is made anew, so that every check
# below looks at it as it is now and nothing in it was edited by hand.
if [ "$push" = 1 ] && [ "$dry_run" = 0 ] && [ -z "$tag_there" ] && [ "$tag_here" = "$head" ] \
  && [ "$(git log -1 --format=%s | cut -d ' ' -f 1-2)" = "release: ${here_tag#v}" ]; then
  # The upstream base stays as it was in a release without upstream changes.
  if git diff --name-only HEAD^ HEAD | grep -vxF -e "$CHANGELOG_FILE" -e VERSION -e "$BASE_FILE" > /dev/null; then
    die "the release ${here_tag} was made here and not pushed, but its commit changes more than a release does. Look at it: git show ${here_tag}"
  fi
  git tag -d "$here_tag" > /dev/null
  git reset --quiet --hard HEAD^
  echo "The release ${here_tag} was made here but never pushed. It was taken back (its commit was ${head}) and is made anew."
  head=$(git rev-parse HEAD)
fi
# What is pushed is the remote's branch and the release commit, nothing else.
if [ "$push" = 1 ] && [ "$(remote_tip)" != "$head" ]; then
  die "this checkout is not where ${TARGET_BRANCH} is on ${REMOTE}. Bring it up to date first (git pull --ff-only), then run this again."
fi

# Upstream's branch, as it is now. What "upstream" is, is not the caller's to say: a ref the
# caller names must be exactly where the configured upstream's branch is. It has to be the tip,
# newest commits included: an upstream commit that was merged while it was still in quarantine
# is told from this fork's own commits only by being in upstream's history.
#
# Upstream's newest commits are not taken into this checkout. They are fetched, as data, into a
# scratch repository in a temporary folder that borrows this checkout's objects
# (objects/info/alternates), so only what this checkout lacks is downloaded; this checkout reads
# them from there for the ancestry checks (GIT_ALTERNATE_OBJECT_DIRECTORIES), nothing of them
# is checked out or run, and the folder is deleted when the script ends, however it ends. A
# pull request's head that the check has to fetch goes there too. No ref and no object of
# them is left in this repository.
scratch=$(mktemp -d)
new_changelog=""
cleanup() {
  rm -rf "$scratch"
  [ -z "$new_changelog" ] || rm -f "$new_changelog"
}
trap cleanup EXIT
git init --quiet --bare "$scratch/upstream.git" || die "couldn't make a scratch repository in $scratch"
objects_here="$(cd "$(git rev-parse --git-common-dir)" && pwd)/objects"
printf '%s\n' "$objects_here" > "$scratch/upstream.git/objects/info/alternates"
if [ -z "$upstream_ref" ]; then
  git --git-dir="$scratch/upstream.git" fetch --quiet --no-tags "$UPSTREAM_URL" "+refs/heads/${UPSTREAM_BRANCH}:refs/sync/upstream" \
    || die "couldn't fetch ${UPSTREAM_BRANCH} from $UPSTREAM_URL"
  upstream_ref=$(git --git-dir="$scratch/upstream.git" rev-parse --verify --quiet "refs/sync/upstream^{commit}") \
    || die "the fetch of ${UPSTREAM_BRANCH} from $UPSTREAM_URL left no commit"
  # The tip fetched must be the tip GitHub reports, whose record the quarantine reads: a newer
  # tip there would hold upstream commits this check could take for the fork's own.
  api_tip=$(gh api "repos/${UPSTREAM_REPO}/git/ref/heads/${UPSTREAM_BRANCH}" --jq '.object.sha' 2> /dev/null) || api_tip=""
  if [ "$api_tip" != "$upstream_ref" ]; then
    die "refused: ${UPSTREAM_BRANCH} was fetched at ${upstream_ref}, but GitHub reports its tip at ${api_tip:-nothing (gh could not be asked)}, so it can't be told which upstream commits this release holds; run it again in a few minutes. Nothing was changed."
  fi
else
  upstream_tip=$(git ls-remote "$UPSTREAM_URL" "refs/heads/${UPSTREAM_BRANCH}" 2> /dev/null | cut -f 1) || upstream_tip=""
  [ -n "$upstream_tip" ] || die "couldn't read ${UPSTREAM_BRANCH} from $UPSTREAM_URL, so $upstream_ref can't be checked against it"
  if [ "$(git rev-parse --verify --quiet "${upstream_ref}^{commit}" || true)" != "$upstream_tip" ]; then
    die "$upstream_ref is not where ${UPSTREAM_BRANCH} of $UPSTREAM_URL is now ($upstream_tip)"
  fi
fi
# Until the release commit is written (below), this checkout also reads the scratch's objects.
export GIT_ALTERNATE_OBJECT_DIRECTORIES="$scratch/upstream.git/objects"
git cat-file -e "${upstream_ref}^{commit}" 2> /dev/null || die "$upstream_ref is not a commit here"

# The last release: the newest release tag whose commit is on this branch's own line. The
# tags are the remote's when there is one, so neither a tag made here and not pushed nor a
# file edited in a commit can move where the last release was.
fetch_remote=""
if git remote get-url "$REMOTE" > /dev/null 2>&1; then
  fetch_remote="$REMOTE"
  tags_of="$REMOTE"
  release_tags=$(git ls-remote --tags "$REMOTE" 'refs/tags/v*') || die "couldn't read the release tags of ${REMOTE}"
  # An annotated tag is listed twice; the line that ends in ^{} names its commit.
  release_tags=$(printf '%s\n' "$release_tags" | awk '{
    name = $2; peeled = 0
    if (substr(name, length(name) - 2) == "^{}") { name = substr(name, 1, length(name) - 3); peeled = 1 }
    if (peeled || !(name in commit)) commit[name] = $1
  } END { for (name in commit) print commit[name], name }')
else
  tags_of="this checkout"
  release_tags=$(git for-each-ref --format='%(objectname) %(*objectname) %(refname)' 'refs/tags/v*' \
    | awk '{ if (NF == 3) print $2, $3; else print $1, $2 }')
fi
own_line=$(mktemp)
git rev-list --first-parent HEAD > "$own_line"
last_tag=""
prev_release=""
while read -r tagged name; do
  name="${name#refs/tags/}"
  [[ "$name" =~ ^v[0-9]{4}\.[0-9]{4}\.[0-9]{4}$ ]] || continue
  grep -qx "$tagged" "$own_line" || continue
  last_tag="$name"
  prev_release="$tagged"
  break
done < <(printf '%s\n' "$release_tags" | sort -k 2,2r)
rm -f "$own_line"
[ -n "$last_tag" ] || die "no release tag of ${tags_of} is on this branch, so there is no last release to start from"
if [ "$(tr -d '[:space:]' < VERSION)" != "${last_tag#v}" ]; then
  die "VERSION says $(tr -d '[:space:]' < VERSION), but the last release ${tags_of} has on this branch is ${last_tag}. A release that was made here is pushed first (--push, or --publish); VERSION is written by a release only."
fi
prev_base=$(git show "${prev_release}:${BASE_FILE}" 2> /dev/null | tr -d '[:space:]') || prev_base=""
if ! [[ "$prev_base" =~ ^[0-9a-f]{40}$ ]] || ! git cat-file -e "${prev_base}^{commit}" 2> /dev/null; then
  die "$BASE_FILE of the last release (${last_tag}) doesn't hold a commit of this repository"
fi
if [ "$(tr -d '[:space:]' < "$BASE_FILE")" != "$prev_base" ]; then
  die "$BASE_FILE was changed since the last release (${last_tag} wrote ${prev_base}). It is written by a release only; put it back: git checkout ${last_tag} -- ${BASE_FILE}"
fi
# The newest upstream commit this branch contains. Every merge base counts, not only the one
# git would name: a branch that merged an upstream side branch on its own has two or more, and
# then no single upstream commit is what it contains. That can't be released until an upstream
# commit that contains them all is brought in (the next ordinary sync does it).
new_bases=$(git merge-base --all HEAD "$upstream_ref" | sort) || die "this branch shares no history with upstream"
[ -n "$new_bases" ] || die "this branch shares no history with upstream"
if [[ "$new_bases" == *$'\n'* ]]; then
  die "this branch contains upstream commits that no single upstream commit contains ($(printf '%s\n' "$new_bases" | cut -c 1-8 | tr '\n' ' ')), so it can't be told which upstream commit it contains: an upstream side branch was merged on its own. Bring in an upstream commit that contains them all, through a sync pull request, then release."
fi
new_base="$new_bases"
if ! git merge-base --is-ancestor "$prev_base" "$new_base"; then
  die "the last release's upstream base ($prev_base) is not an ancestor of the upstream commit this branch now contains ($new_base)"
fi

# One clock reading for the version and the changelog heading. RELEASE_NOW replaces the clock
# in tests: "YYYY.MMDD.HHMM YYYY-MM-DD HH:MM".
now="${RELEASE_NOW:-$(TZ="$RELEASE_TZ" date '+%Y.%m%d.%H%M %Y-%m-%d %H:%M')}"
read -r version day time <<< "$now"
[[ "$version" =~ ^[0-9]{4}\.[0-9]{4}\.[0-9]{4}$ ]] || die "\"$version\" is not a version (YYYY.MMDD.HHMM)"
tag="v${version}"

if git rev-parse --verify --quiet "refs/tags/${tag}" > /dev/null; then
  die "tag ${tag} already exists. Nothing was changed; run it again in a minute."
fi
if git remote get-url "$REMOTE" > /dev/null 2>&1; then
  if git ls-remote --exit-code --tags "$REMOTE" "refs/tags/${tag}" > /dev/null 2>&1; then
    die "tag ${tag} already exists on ${REMOTE}. Nothing was changed; run it again in a minute."
  fi
fi

# The rule, for what was merged since the last release. The quarantine asks about the upstream
# this fork follows, as resolved above.
rule_code=0
rule_notes=""
notes_file=$(mktemp)
rule_text=$(SYNC_COOLDOWN_REPO="${FORK_REPO:-${GITHUB_REPOSITORY:-}}" UPSTREAM_REPO="$UPSTREAM_REPO" \
  UPSTREAM_BRANCH="$UPSTREAM_BRANCH" bash "${script_dir}/sync-cooldown-release.sh" \
  --since "$prev_release" --prev-base "$prev_base" --new-base "$new_base" --upstream-ref "$upstream_ref" \
  --branch "$TARGET_BRANCH" --remote "$fetch_remote" --notes "$notes_file" --scratch "$scratch/upstream.git") || rule_code=$?
if [ "$rule_code" = 0 ]; then rule_notes=$(cat "$notes_file"); fi
rm -f "$notes_file"
# Why the release is refused, when it is. Anything but a clear yes refuses.
rule_refusal() {
  if [ "$rule_code" = 1 ]; then
    printf 'release: refused. %s\n' "$rule_text"
  else
    printf 'release: refused. It could not be decided whether what was merged since the last release met the sync rule, and no release is cut without that answer.\n'
    [ -z "$rule_text" ] || printf '%s\n' "$rule_text"
    printf 'It needs the GitHub CLI on PATH, signed in (gh auth status), and a network.\n'
  fi
}
if [ "$rule_code" != 0 ] && [ "$dry_run" = 0 ]; then
  rule_refusal >&2
  die "nothing was changed"
fi

# Every upstream commit of the range gets its line; the count below makes sure of it.
upstream_lines=$(git -c log.showSignature=false log --no-merges --pretty='- %s' "${prev_base}..${new_base}")
listed=$(printf '%s' "$upstream_lines" | grep -c '^- ' || true)
in_range=$(git rev-list --count --no-merges "${prev_base}..${new_base}")
if [ "$listed" != "$in_range" ]; then
  die "the changelog entry would list ${listed} upstream changes, but there are ${in_range} since the last release"
fi
own_lines=$(git -c log.showSignature=false log --no-merges --pretty='- %s' "${prev_release}..HEAD" --not "$new_base")
short=$(git rev-parse --short=8 "$new_base")

entry() {
  printf '## %s — %s %s\n\n' "$version" "$day" "$time"
  # A waived quarantine stays on record with the release that shipped it.
  if [ -n "$rule_notes" ]; then printf '%s\n\n' "$rule_notes"; fi
  if [ -z "$upstream_lines" ] && [ -z "$own_lines" ]; then
    printf -- '- rebuild only (upstream base or dependency refresh)\n\n'
  fi
  if [ -n "$upstream_lines" ]; then printf '### upstream (%s)\n%s\n\n' "$UPSTREAM_NAME" "$upstream_lines"; fi
  if [ -n "$own_lines" ]; then printf '### %s\n%s\n\n' "$OWN_NAME" "$own_lines"; fi
}

if [ "$dry_run" = 1 ]; then
  echo "Dry run: nothing is written, committed, tagged or pushed."
  echo
  echo "VERSION:              $version (was $(tr -d '[:space:]' < VERSION))"
  echo "Tag:                  $tag"
  echo "Commit:               release: ${version} (upstream ${short})"
  echo "$BASE_FILE:  $new_base (was $prev_base)"
  echo
  echo "New entry in ${CHANGELOG_FILE}:"
  echo
  entry
  if [ "$rule_code" != 0 ]; then
    echo "A real run would stop here:"
    rule_refusal
    exit 1
  fi
  [ -z "$rule_text" ] || printf '%s\n' "$rule_text"
  exit 0
fi

# From here on this checkout writes (the release commit and tag): only its own objects, so
# nothing that exists only in the scratch repository is ever taken for present here.
unset GIT_ALTERNATE_OBJECT_DIRECTORIES
new_changelog=$(mktemp)
{
  printf '%s\n\n' "$CHANGELOG_TITLE"
  entry
  tail -n +3 "$CHANGELOG_FILE"
} > "$new_changelog"
cp "$new_changelog" "$CHANGELOG_FILE"
printf '%s\n' "$version" > VERSION
printf '%s\n' "$new_base" > "$BASE_FILE"

git add VERSION "$CHANGELOG_FILE" "$BASE_FILE"
git commit --quiet -m "release: ${version} (upstream ${short})"
git tag -a "$tag" -m "CodeHarden ${version} (upstream ${short})"
echo "Released CodeHarden ${version} (${tag}), upstream base ${short}."
[ -z "$rule_text" ] || printf '%s\n' "$rule_text"

if [ "$push" = 1 ]; then
  # One atomic push, never forced: both the commit and the tag land, or neither.
  git push --atomic "$REMOTE" "HEAD:refs/heads/${TARGET_BRANCH}" "refs/tags/${tag}"
  echo "Pushed ${TARGET_BRANCH} and ${tag} to ${REMOTE}."
  if [ "$publish" = 1 ]; then
    start_workflow "$tag"
  else
    echo "Not published. To publish it: scripts/harden/release.sh --publish"
  fi
else
  echo "Not pushed. To push it, or to push and publish it: scripts/harden/release.sh --push, or --publish"
fi
