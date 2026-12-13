#!/usr/bin/env bash
# The owner's decision on a sync pull request, and carrying it out
# (docs/codeharden-sync-cooldown.md, "The owner's decision").
#
# No sync is merged by itself. The second review approves (`sync-approved` is its verdict) and
# puts the decision to the owner in CodeHarden; a sync is merged only on the owner's explicit
# yes there, for that pull request and that head, by a session that runs this script. A push
# after the yes is another head, and the yes does not cover it.
#
#   sync-merge.sh check <number> --head <sha> [--owner-reviewed <sha>]
#       whether the pull request may be merged now. Changes nothing but its "Sync quarantine"
#       status. The daily sync workflow runs `check-all`.
#   sync-merge.sh merge <number> --head <sha> [--owner-reviewed <sha>]
#       the same checks, then merges it with a merge commit at exactly that head
#       (`gh pr merge <number> --merge --match-head-commit <sha>`, never `--admin`). Run it only
#       on the owner's explicit yes, given in CodeHarden, for this pull request and this head.
#   sync-merge.sh check-all
#       `check` for every open sync pull request into the working branch.
#
# What it requires, all of it, and it refuses on anything else:
#   - a pull request into the working branch from a `sync/...` branch of this repository,
#     whose head is still <sha>;
#   - the label `sync-approved` on it, and no `sync-hold`, read from the pull request itself;
#   - the rule (scripts/harden/sync-cooldown.sh) satisfied for that head (approved, not on hold,
#     nothing pushed since the approval, every upstream commit it brings out of quarantine), or
#     waived, which stands in for the quarantine only;
#   - the head is upstream code, or one merge whose first parent is upstream's and whose second
#     is the working branch's;
#   - it changes none of the protected paths (PROTECTED_PATHS in the working branch's
#     .github/workflows/upstream-sync-merge.yml);
#   - every check on the head finished and passed, at least one, and GitHub reports it
#     mergeable.
# Checks still queued or running on the head (the label starts the "Sync quarantine" job), or
# a mergeability GitHub hasn't worked out yet, are waited for, up to five minutes, and then
# everything above is asked again; a failed check refuses at once, and when the five minutes
# pass with checks still running the answer is not-ready, naming them.
# --owner-reviewed <sha> is for a sync the reviews labelled `sync-needs-review` because its
# head is not one plain merge, or because it changes protected paths, and that the owner said
# yes to in CodeHarden all the same, naming this head. It lifts exactly those two refusals, the
# shape and the protected paths, and only when <sha> is the pull request's head; it says what it
# lifted. Every other condition stays.
# It never releases: the release is cut afterwards with scripts/harden/release.sh.
#
# Prints `key: value` lines (state, short, detail) and exits 0 when it is ready (check) or was
# merged (merge), 1 when it is not, and 2 when it could not be told: that is never a yes.
#
# Runs inside a git repository whose `origin` is this repository (a checkout of the working
# branch on the owner's machine, or the workflow's bare one). Nothing is checked out or run of
# the pull request or of upstream: their commits are fetched as data into a scratch repository
# in a temporary folder, which is deleted when the script ends. Which upstream and branches:
# the fork's configuration (scripts/harden/fork-config.sh). Needs `git` and `gh`, signed in (for
# `merge`, with the right to merge). Plain bash, also on macOS's bash 3.2.
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/harden/sync-cooldown.sh
. "${script_dir}/sync-cooldown.sh"

mode="${1:-}"
number=""
head=""
reviewed=""
case "$mode" in
  check | merge) number="${2:-}"; shift 2 || true ;;
  check-all) shift ;;
  *) sed -n '2,52p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
while [ $# -gt 0 ]; do
  case "$1" in
    --head) head="${2:-}"; shift ;;
    --owner-reviewed) reviewed="${2:-}"; shift ;;
    *) echo "sync-merge: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
if [ "$mode" != "check-all" ] && ! { [[ "$number" =~ ^[1-9][0-9]*$ ]] && [[ "$head" =~ ^[0-9a-f]{40}$ ]]; }; then
  echo "sync-merge: ${mode} needs the pull request's number and --head with its full commit id" >&2
  exit 2
fi
if [ -n "$reviewed" ] && { [ "$mode" = "check-all" ] || ! [[ "$reviewed" =~ ^[0-9a-f]{40}$ ]]; }; then
  echo "sync-merge: --owner-reviewed takes the full commit id of the head the owner said yes to, for check or merge" >&2
  exit 2
fi

FORK_CONFIG_WHO="sync-merge"
# shellcheck source=scripts/harden/fork-config.sh
. "${script_dir}/fork-config.sh"
fork_config_resolve UPSTREAM_REPO UPSTREAM_BRANCH HARDEN_BRANCH
# The repository asked: this clone's origin when it is on GitHub.
SYNC_COOLDOWN_REPO="${FORK_REPO:-${SYNC_COOLDOWN_REPO:-}}"
cd_init
CD_BRANCH="$HARDEN_BRANCH"

summary() {
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
}
# The answer for one pull request: SM_STATE, SM_SHORT, SM_DETAIL.
answer() { SM_STATE="$1" SM_SHORT="$2" SM_DETAIL="${3:-}"; }
print_answer() {
  printf 'state: %s\nshort: %s\ndetail: %s\nlifted: %s\n' "$SM_STATE" "$SM_SHORT" "$SM_DETAIL" "${lifted:-}"
}

# The scratch repository: upstream's branch and the working branch, as data. It lives in
# CD_TMP, which sync-cooldown.sh deletes when the script ends.
origin_url=$(git remote get-url origin 2> /dev/null) || origin_url=""
scratch="$CD_TMP/sync.git"
prepare() {
  [ -n "$origin_url" ] || { cd_problem "this repository has no remote named origin"; return 2; }
  git init --quiet --bare "$scratch" || { cd_problem "a scratch repository could not be made"; return 2; }
  git -C "$scratch" remote add origin "$origin_url"
  git -C "$scratch" fetch --quiet --no-tags "${UPSTREAM_URL:-https://github.com/${UPSTREAM_REPO}}" \
    "+refs/heads/${UPSTREAM_BRANCH}:refs/sync/upstream" 2> /dev/null \
    || { cd_problem "${UPSTREAM_BRANCH} of ${UPSTREAM_REPO} could not be fetched"; return 2; }
  git -C "$scratch" fetch --quiet --no-tags origin "+refs/heads/${HARDEN_BRANCH}:refs/sync/target" 2> /dev/null \
    || { cd_problem "${HARDEN_BRANCH} could not be fetched from origin"; return 2; }
  # The tip fetched must be the tip GitHub's record reports, or the upstream commits a head
  # brings and their record would not be the same branch: then it can't be told.
  local fetched
  fetched=$(git -C "$scratch" rev-parse --verify --quiet "refs/sync/upstream^{commit}") \
    || { cd_problem "the fetch of ${UPSTREAM_BRANCH} left no commit"; return 2; }
  UQ_TIP=""
  uq_read_tip || return 2
  if [ "$UQ_TIP" != "$fetched" ]; then
    cd_problem "${UPSTREAM_BRANCH} of ${UPSTREAM_REPO} was fetched at ${fetched}, but GitHub reports its tip at ${UQ_TIP}; ask again in a few minutes"
    return 2
  fi
}

# The protected paths, from the working branch's own workflow file: the one list.
protected_paths() {
  git -C "$scratch" show "refs/sync/target:.github/workflows/upstream-sync-merge.yml" 2> /dev/null \
    | sed -n 's/^  PROTECTED_PATHS: //p'
}

# Whether pull request $1 at head $2 may be merged now. Sets SM_*; returns 0, 1 or 2.
evaluate() {
  local pr="$1" expected="$2" code=0 verdict state detail parents paths touched checks bad out
  local mergeable="null" merge_state="" now_head="" running
  lifted=""
  SM_PENDING=0
  if ! cd_read_pull_request "$pr"; then answer unknown "Pull request #${pr} could not be read." "$(cd_problem_text)"; return 2; fi
  if [ "$PR_BASE" != "$HARDEN_BRANCH" ] || [ "$PR_STATE" != "open" ]; then
    answer not-ready "#${pr} is not an open pull request into ${HARDEN_BRANCH}."; return 1
  fi
  case "$PR_HEAD_REF" in
    "${SYNC_HEAD_PREFIX}"*) ;;
    *) answer not-ready "#${pr} is not a sync pull request: its branch ${PR_HEAD_REF} is not ${SYNC_HEAD_PREFIX}..."; return 1 ;;
  esac
  if [ "$(cd_lower "$PR_HEAD_REPO")" != "$(cd_lower "$CD_REPO")" ]; then
    answer not-ready "#${pr}'s branch is in ${PR_HEAD_REPO}, not in ${CD_REPO}."; return 1
  fi
  if [ "$PR_HEAD" != "$expected" ]; then
    answer not-ready "#${pr}'s head is ${PR_HEAD:0:8}, not ${expected:0:8}: something was pushed, and a decision about the other head does not cover it." \
      "A decision is for one head. Review the new head and ask again."
    return 1
  fi
  if [ -n "$reviewed" ] && [ "$reviewed" != "$PR_HEAD" ]; then
    answer not-ready "#${pr}: --owner-reviewed names ${reviewed:0:8}, not the head ${PR_HEAD:0:8}." \
      "The owner's review of a head that is not one plain merge, or that changes protected paths, is for exactly that head."
    return 1
  fi
  # The labels, from the pull request itself, before anything else: approved and not on hold. A
  # waiver of the quarantine changes neither.
  if [ "$PR_HAS_HOLD" = "true" ]; then
    answer not-ready "#${pr} has the label ${HOLD_LABEL}." "It is not merged while the label is on."; return 1
  fi
  if [ "$PR_HAS_APPROVED" != "true" ]; then
    answer not-ready "#${pr} does not have the label ${APPROVED_LABEL}." "It is merged only once ${APPROVED_LABEL} was applied after its last push."; return 1
  fi
  if ! git -C "$scratch" cat-file -e "${PR_HEAD}^{commit}" 2> /dev/null \
    && ! git -C "$scratch" fetch --quiet --no-tags origin "$PR_HEAD" 2> /dev/null; then
    answer unknown "#${pr}'s head ${PR_HEAD:0:8} could not be fetched."; return 2
  fi

  # The rule, which also writes the pull request's "Sync quarantine" status.
  verdict=$(cd "$scratch" && SYNC_COOLDOWN_REPO="$CD_REPO" HARDEN_BRANCH="$HARDEN_BRANCH" \
    bash "${script_dir}/sync-cooldown-report.sh" pull-request "$pr" --head "$PR_HEAD" \
    --upstream-ref refs/sync/upstream --target-ref refs/sync/target) || code=$?
  state=$(sed -n 's/^state: //p' <<< "$verdict")
  detail=$(sed -n 's/^detail: //p' <<< "$verdict")
  if [ "$code" = 1 ]; then answer not-ready "#${pr}: the sync rule does not hold (${state})." "$detail"; return 1; fi
  if [ "$code" != 0 ] || { [ "$state" != "satisfied" ] && [ "$state" != "waived" ]; }; then
    answer unknown "#${pr}: the sync rule could not be evaluated." "$detail"; return 2
  fi

  # Upstream code only, plus one merge with the working branch: unless the owner reviewed this
  # very head (checked above), and then it is said.
  lifted=""
  if ! git -C "$scratch" merge-base --is-ancestor "$PR_HEAD" refs/sync/upstream; then
    read -r -a parents <<< "$(git -C "$scratch" rev-list --parents -n 1 "$PR_HEAD" | cut -d ' ' -f 2-)"
    if [ "${#parents[@]}" -ne 2 ] || ! git -C "$scratch" merge-base --is-ancestor "${parents[0]}" refs/sync/upstream \
      || ! git -C "$scratch" merge-base --is-ancestor "${parents[1]}" refs/sync/target; then
      if [ -z "$reviewed" ]; then
        answer not-ready "#${pr}'s head is neither upstream code nor one merge of upstream with ${HARDEN_BRANCH}." \
          "Merged only on the owner's yes for this head, with --owner-reviewed ${PR_HEAD}."
        return 1
      fi
      lifted="the head is not one plain merge of upstream with ${HARDEN_BRANCH}"
    fi
  fi

  # The protected paths.
  paths=$(protected_paths)
  if [ -z "$paths" ]; then answer unknown "The protected paths could not be read from ${HARDEN_BRANCH}."; return 2; fi
  # shellcheck disable=SC2086 # a list of paths
  if ! touched=$(git -C "$scratch" diff --name-only "refs/sync/target...${PR_HEAD}" -- $paths); then
    answer unknown "#${pr}'s changes against ${HARDEN_BRANCH} could not be listed."; return 2
  fi
  if [ -n "$touched" ]; then
    if [ -z "$reviewed" ]; then
      answer not-ready "#${pr} changes protected paths: $(tr '\n' ' ' <<< "$touched")" \
        "Merged only on the owner's yes for this head, with --owner-reviewed ${PR_HEAD}."
      return 1
    fi
    lifted="${lifted:+${lifted}; }it changes protected paths: $(tr '\n' ' ' <<< "$touched" | sed 's/ $//')"
  fi

  # Every check finished and passed. A check that failed refuses at once; one still queued or
  # running (adding the label starts the "Sync quarantine" job) is pending: decide() waits.
  if ! checks=$(cd_gh api --paginate "repos/${CD_REPO}/commits/${PR_HEAD}/check-runs?filter=latest&per_page=100" \
    --jq '.check_runs[] | "\(.status) \(.conclusion // "none") \(.name)"'); then
    answer unknown "#${pr}'s checks could not be read." "$(cd_problem_text)"; return 2
  fi
  if [ -z "$checks" ]; then answer not-ready "#${pr}'s head has no checks yet."; return 1; fi
  bad=$(grep -E '^completed ' <<< "$checks" | grep -vE '^completed (success|skipped|neutral) ' || true)
  if [ -n "$bad" ]; then answer not-ready "#${pr}: not every check has passed: $(tr '\n' ';' <<< "$bad")"; return 1; fi
  running=$(grep -vE '^completed ' <<< "$checks" | cut -d ' ' -f 3- || true)
  if [ -n "$running" ]; then
    SM_PENDING=1
    answer not-ready "#${pr}: checks are still running: $(tr '\n' ';' <<< "$running")"; return 1
  fi

  # Mergeable, at the same head. GitHub works mergeability out after it is asked, and takes a
  # while to count a status that was just written: pending too, and decide() waits.
  if ! out=$(cd_gh api "repos/${CD_REPO}/pulls/${pr}" --jq '"\(.mergeable) \(.mergeable_state) \(.head.sha)"'); then
    answer unknown "#${pr} could not be read again." "$(cd_problem_text)"; return 2
  fi
  read -r mergeable merge_state now_head <<< "$out"
  if [ "$now_head" != "$expected" ]; then answer not-ready "#${pr}'s head changed while it was looked at."; return 1; fi
  if [ "$mergeable" != "true" ] || { [ "$merge_state" != "clean" ] && [ "$merge_state" != "has_hooks" ]; }; then
    [ "$mergeable" != "null" ] && [ "$merge_state" != "unstable" ] || SM_PENDING=1
    answer not-ready "GitHub doesn't report #${pr} as mergeable (mergeable: ${mergeable}, state: ${merge_state})."; return 1
  fi
  if [ -n "$lifted" ]; then
    answer ready "#${pr} at ${expected:0:8} is ready, on the owner's review of this head: the rule ${state}, every check passed, mergeable." \
      "Lifted by --owner-reviewed ${expected}: ${lifted}. ${detail}"
  else
    answer ready "#${pr} at ${expected:0:8} is ready for the owner's decision: the rule ${state}, upstream code only, no protected path, every check passed, mergeable." "$detail"
  fi
}
lifted=""

# The one wait. Adding `sync-approved` starts the job that writes the "Sync quarantine" status,
# so right after the label a check on the head is still queued or running, and GitHub takes a
# while to count the status it wrote. While that is all that stands in the way (SM_PENDING),
# ask again every CHECKS_POLL_SECONDS, up to CHECKS_WAIT_SECONDS. Every round is the whole of
# evaluate() on fresh data: the pull request and its head, the labels, the rule, the shape, the
# protected paths, the checks and mergeability, so nothing read before the wait decides. Any
# other answer, a failed check included, is final at once. SYNC_MERGE_SLEEP is for the tests,
# which pass a stand-in for `sleep` that moves their GitHub on instead of waiting.
CHECKS_WAIT_SECONDS=300
CHECKS_POLL_SECONDS=15
decide() {
  local pr="$1" expected="$2" code waited=0
  while :; do
    code=0
    evaluate "$pr" "$expected" || code=$?
    if [ "$code" != 1 ] || [ "$SM_PENDING" != 1 ]; then return "$code"; fi
    if [ "$waited" -ge "$CHECKS_WAIT_SECONDS" ]; then
      SM_DETAIL="Still so after waiting $((CHECKS_WAIT_SECONDS / 60)) minutes; ask again once it has finished."
      return 1
    fi
    "${SYNC_MERGE_SLEEP:-sleep}" "$CHECKS_POLL_SECONDS"
    waited=$((waited + CHECKS_POLL_SECONDS))
  done
}

if [ "$mode" = "check-all" ]; then
  if ! prepare; then echo "sync-merge: $(cd_problem_text)" >&2; exit 2; fi
  if ! rows=$(cd_gh api --paginate "repos/${CD_REPO}/pulls?state=open&base=${HARDEN_BRANCH}&per_page=100" \
    --jq ".[] | select(.head.ref | startswith(\"${SYNC_HEAD_PREFIX}\")) | \"\(.number) \(.head.sha)\""); then
    echo "sync-merge: the open pull requests couldn't be listed: $(cd_problem_text)" >&2
    exit 2
  fi
  summary "### Sync pull requests and the owner's decision"
  summary ""
  [ -n "$rows" ] || { echo "No open sync pull request into ${HARDEN_BRANCH}."; summary "No open sync pull request."; exit 0; }
  while read -r pr sha; do
    [[ "$pr" =~ ^[0-9]+$ && "$sha" =~ ^[0-9a-f]{40}$ ]] || continue
    code=0
    decide "$pr" "$sha" || code=$?
    case "$code" in
      0) echo "::notice::${SM_SHORT} Nothing is merged by this workflow: the owner decides in CodeHarden." ;;
      1) echo "#${pr}: ${SM_SHORT} ${SM_DETAIL}" ;;
      *) echo "::warning::${SM_SHORT} ${SM_DETAIL} It is looked at again on the next run." ;;
    esac
    summary "- ${SM_SHORT}"
  done <<< "$rows"
  exit 0
fi

if ! prepare; then
  answer unknown "Nothing was merged: the pull request could not be looked at." "$(cd_problem_text)"
  print_answer
  exit 2
fi
code=0
decide "$number" "$head" || code=$?
if [ "$code" != 0 ] || [ "$mode" = "check" ]; then
  [ "$code" = 0 ] || SM_SHORT="Not merged: ${SM_SHORT}"
  print_answer
  exit "$code"
fi
# merge: the owner said yes to this pull request at this head. A merge commit, at exactly that
# head, with the sign-in's own rights: never --admin.
if ! gh pr merge "$number" --repo "$CD_REPO" --merge --match-head-commit "$head" 2> "$CD_TMP/merge.log"; then
  answer not-ready "Not merged: GitHub refused the merge of #${number}." "$(head -n 3 "$CD_TMP/merge.log" | tr '\n' ' ')"
  print_answer
  exit 1
fi
answer merged "Merged #${number} at ${head:0:8} into ${HARDEN_BRANCH}, with a merge commit." \
  "${lifted:+Lifted on the review of this head by the owner: ${lifted}. }Cut the release next with scripts/harden/release.sh, which asks the rule again."
print_answer
