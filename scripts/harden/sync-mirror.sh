#!/usr/bin/env bash
# The mirror branch, kept as upstream was 48 hours ago (docs/codeharden-sync-cooldown.md, "The
# mirror branch"). The sync workflow's job "mirror" runs it every day.
#
# No upstream commit is brought into this repository before it has been on upstream's branch
# for QUARANTINE_HOURS, the mirror branch included: a clone that fetches every branch would
# otherwise get upstream's newest commits, and a push to the mirror can start workflows on
# them. So the mirror moves forward only to the newest upstream commit out of quarantine, as
# scripts/harden/upstream-eligible.sh names it, and never further:
#   1. asks the helper `latest`, against the mirror as it is now;
#   2. when it names a commit, fetches exactly that commit by its id from upstream (never the
#      branch, so nothing newer comes with it) and checks that it is the commit that arrived;
#   3. checks that the mirror fast-forwards to it, and pushes it to the mirror branch. A plain
#      push, never forced: git itself refuses anything that isn't a fast-forward.
#
#   sync-mirror.sh --mirror-ref <ref> --push <url>
#
# Runs inside a full (not shallow) clone, a bare one in the workflow, that has the mirror
# branch as it is now at <ref>. <url> is this repository; the workflow gives the credential
# for it in the clone's configuration, for that URL only. Which upstream, and the names of the
# mirror and working branches: the fork's configuration (scripts/harden/fork-config.sh).
#
# Prints `key: value` lines (state, short, commit, detail) and exits
#   0  advanced (the mirror is now at `commit`), or current (nothing is out of quarantine that
#      the mirror lacks; the mirror stays where it is, also when it is ahead of that commit:
#      it is never moved back);
#   1  refused: the mirror can't be fast-forwarded to the commit, upstream's history was
#      rewritten inside the quarantine, or the push was refused; nothing was pushed;
#   2  unknown: the quarantine could not be evaluated, or the commit could not be fetched.
# Plain bash, also on macOS's bash 3.2. Needs `git` and `gh`.
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
mirror_ref=""
push_url=""
while [ $# -gt 0 ]; do
  case "$1" in
    --mirror-ref) mirror_ref="${2:-}"; shift ;;
    --push) push_url="${2:-}"; shift ;;
    *) echo "sync-mirror: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

answer() {
  printf 'state: %s\nshort: %s\ncommit: %s\ndetail: %s\n' "$1" "$2" "${3:-}" "${4:-}"
  case "$1" in advanced | current) exit 0 ;; unknown) exit 2 ;; *) exit 1 ;; esac
}

if [ -z "$mirror_ref" ] || [ -z "$push_url" ]; then
  echo "sync-mirror: needs --mirror-ref and --push" >&2
  exit 2
fi
FORK_CONFIG_WHO="sync-mirror"
# shellcheck source=scripts/harden/fork-config.sh
. "${script_dir}/fork-config.sh"
fork_config_resolve UPSTREAM_REPO UPSTREAM_BRANCH HARDEN_BRANCH MIRROR_BRANCH
upstream_url="${UPSTREAM_URL:-https://github.com/${UPSTREAM_REPO}}"
mirror=$(git rev-parse --verify --quiet "${mirror_ref}^{commit}") \
  || answer unknown "The mirror branch is not in this clone." "" "${mirror_ref} is not a commit here; fetch ${MIRROR_BRANCH} from this repository first."

# 1. The newest upstream commit out of quarantine that the mirror lacks. The helper's output is
#    kept whole, and only a clear yes with a full id goes on.
code=0
verdict=$(bash "${script_dir}/upstream-eligible.sh" latest --target-ref "$mirror_ref") || code=$?
state=$(sed -n 's/^state: //p' <<< "$verdict")
commit=$(sed -n 's/^commit: //p' <<< "$verdict")
short=$(sed -n 's/^short: //p' <<< "$verdict")
detail=$(sed -n 's/^detail: //p' <<< "$verdict")
finding=$(sed -n 's/^finding: //p' <<< "$verdict")
case "$state" in
  none | up-to-date)
    if [ "$code" = 1 ]; then
      answer current "${MIRROR_BRANCH} stays at ${mirror:0:8}: ${short}" "" "$detail"
    fi ;;
  rewritten)
    if [ "$code" = 1 ]; then
      answer rewritten "${MIRROR_BRANCH} stays at ${mirror:0:8}: ${short}" "" "${finding:-$detail}"
    fi ;;
esac
if [ "$code" != 0 ] || [ "$state" != "eligible" ] || ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  answer unknown "The quarantine could not be evaluated; ${MIRROR_BRANCH} stays at ${mirror:0:8}." "" "${detail:-The quarantine helper gave no answer.}"
fi

# 2. Exactly that commit, by its id.
if ! git fetch --quiet --no-tags "$upstream_url" "$commit" 2> /dev/null; then
  answer unknown "Upstream ${commit:0:8} could not be fetched; ${MIRROR_BRANCH} stays at ${mirror:0:8}." "" "Fetching ${commit} by its id from ${upstream_url} failed."
fi
if [ "$(git rev-parse --verify --quiet FETCH_HEAD)" != "$commit" ]; then
  answer unknown "What was fetched is not upstream ${commit:0:8}; ${MIRROR_BRANCH} stays at ${mirror:0:8}." "" "The fetch of ${commit} from ${upstream_url} left FETCH_HEAD at another commit."
fi
git update-ref refs/sync/upstream "$commit"

# 3. A fast-forward only.
if ! git merge-base --is-ancestor "$mirror" "$commit"; then
  answer diverged "${MIRROR_BRANCH} can't be fast-forwarded to upstream ${commit:0:8}." "$commit" \
    "${MIRROR_BRANCH} has commits that upstream ${UPSTREAM_BRANCH} doesn't have (${mirror} is not an ancestor of ${commit}). ${MIRROR_BRANCH} must stay a pure mirror; nothing was changed. Move those commits to another branch and reset ${MIRROR_BRANCH} by hand."
fi
log=$(mktemp)
trap 'rm -f "$log"' EXIT
if ! git push "$push_url" "refs/sync/upstream:refs/heads/${MIRROR_BRANCH}" 2> "$log"; then
  cat "$log" >&2
  if grep -qi "workflow" "$log"; then
    answer push-refused "The push of ${MIRROR_BRANCH} was refused: upstream changed a file in .github/workflows." "$commit" \
      "GITHUB_TOKEN may not create or change workflow files. Fast-forward ${MIRROR_BRANCH} by hand to exactly this commit, which is out of quarantine: git fetch ${upstream_url} ${commit} && git push ${push_url} ${commit}:refs/heads/${MIRROR_BRANCH} (a push with your own sign-in starts this repository's workflows for that branch)."
  fi
  answer push-refused "Pushing ${MIRROR_BRANCH} failed." "$commit" \
    "If the message above is a permission error, check Settings > Actions > General > Workflow permissions (the workflow asks for contents: write itself) and any branch protection or ruleset on ${MIRROR_BRANCH}."
fi
cat "$log" >&2
answer advanced "Fast-forwarded ${MIRROR_BRANCH} from ${mirror:0:8} to upstream ${commit:0:8}, the newest commit out of quarantine." "$commit" "$short"
