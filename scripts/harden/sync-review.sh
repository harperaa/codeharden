#!/usr/bin/env bash
# The mechanical steps of the two sync reviews, as code (docs/codeharden-sync-cooldown.md,
# "What is enforced, and what is an instruction"). A review runs this, reads the diff, judges
# it and reports; which pull requests need a review, what GitHub's records say about one, and
# which label it may get are this script's answers, the same every time.
#
#   sync-review.sh pending
#       the open sync pull requests into the working branch, and which of them needs a review:
#       one row each, `pr: <number> <head> <needs> <why>`:
#         first  no-label              no sync label yet: the first review has not finished
#         second no-verdict            only sync-first-pass: the second review is next
#         second pushed-since-verdict  pushed to after its verdict label: review it again
#         hold   approved-then-pushed  pushed to after sync-approved: a serious finding
#         none   approved-unchanged or verdict-unchanged: nothing to do
#       `state` is review (a row needs second or hold), waiting (only first) or nothing.
#   sync-review.sh facts <number> --head <sha> [--review first|second]
#       what GitHub's records say about that pull request at exactly that head: the quarantine
#       helper's answer for the head, or for its first parent when the head is a merge
#       (`eligibility`), the head's shape, the protected paths and workflow files it changes,
#       every check on that head and whether the tests ran on it (`tests`: passed when every
#       test shard ran its test step and passed; failed, skipped, running, missing or
#       unknown otherwise; only passed is a pass), the sync labels with the time
#       each was added, the last push and the labels added before it, and a `blocking` line for
#       each reason it may not be approved. `state` is clear or blocked. With --review first,
#       the blockers about the reviews' own labels (no sync-first-pass yet) are left out.
#   sync-review.sh label <number> --head <sha> --review first|second --verdict <verdict>
#       sets the review's verdict: first-pass, needs-review or hold for the first review;
#       approved, needs-review or hold for the second. Refuses, writing nothing, when the head
#       moved, when the verdict is not the calling review's, when first-pass would follow a
#       verdict already given, for first-pass when `facts --review first` is not clear, and for
#       approved when `facts` is not clear. Those two read the pull request again after `facts`
#       and refuse if the head or its labels changed meanwhile. That read can't rule out a push
#       between it and the write (GitHub's label call has no head condition), so the pull
#       request is read once more after the write: if the head moved, the label the call added
#       (first-pass or approved) is taken off again and refused (`unknown` when that fails: take
#       the label off by hand), while needs-review and hold stay on the new head, said in a
#       `moved` line. When that read fails, the label the call added (first-pass or approved) is
#       taken off again too and the answer is `unknown`
#       (needs-review and hold stay on). Labels only go up:
#       hold and needs-review take sync-approved off; sync-needs-review and sync-hold are never
#       taken off, and sync-approved is never put next to them.
#
# Prints `key: value` lines and exits 0 (an answer, or a label set), 1 (the head moved, not a
# sync pull request, or a label refused) or 2 (it could not be told: never a yes).
#
# It fetches nothing and never merges: it reads GitHub with `gh api` and this clone with git,
# and its only writes are `gh pr edit --add-label/--remove-label` and, when the repository lacks
# it, `gh label create sync-first-pass`. The quarantine is asked through
# scripts/harden/upstream-eligible.sh, unchanged; when that needs the newest commit out of
# quarantine in this clone, `eligibility` says `unknown <newest>`, and the review fetches
# exactly that commit as the helper allows and asks again. Run it from the working branch's own
# copy, in a clone where the working branch is up to date as its remote-tracking ref
# (--target-ref <ref> names another). Which repository, upstream and branch: the fork's
# configuration (scripts/harden/fork-config.sh). Plain bash, also on macOS's bash 3.2.
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/harden/sync-cooldown.sh
. "${script_dir}/sync-cooldown.sh"

FIRST_PASS_LABEL="sync-first-pass"
NEEDS_LABEL="sync-needs-review"
SYNC_LABELS="${FIRST_PASS_LABEL} ${APPROVED_LABEL} ${NEEDS_LABEL} ${HOLD_LABEL}"
# The CI jobs that run the whole suite, one per shard (`Test (1/3)`, `Test (2/3)`, ...: the
# job "test" in .github/workflows/ci.yml), and the step in each that runs it.
TEST_JOB_PREFIX="Test ("
TEST_SHARD_RE='^Test \(([1-9][0-9]*)/([1-9][0-9]*)\)$'
TEST_STEP="Run pnpm test"

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 2; }
mode="${1:-}"
number="" head="" review="" verdict="" target_ref=""
case "$mode" in
  pending) shift ;;
  facts | label) number="${2:-}"; shift 2 || true ;;
  *) usage ;;
esac
while [ $# -gt 0 ]; do
  case "$1" in
    --head) head="${2:-}"; shift ;;
    --review) review="${2:-}"; shift ;;
    --verdict) verdict="${2:-}"; shift ;;
    --target-ref) target_ref="${2:-}"; shift ;;
    *) echo "sync-review: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
if [ "$mode" != "pending" ] && ! { [[ "$number" =~ ^[1-9][0-9]*$ ]] && [[ "$head" =~ ^[0-9a-f]{40}$ ]]; }; then
  echo "sync-review: ${mode} needs the pull request's number and --head with its full commit id" >&2
  exit 2
fi
if [ "$mode" = "facts" ] && ! { [ -z "$review" ] || [ "$review" = "first" ] || [ "$review" = "second" ]; }; then
  echo "sync-review: facts takes --review first or second" >&2
  exit 2
fi
if [ "$mode" = "label" ]; then
  case "${review}:${verdict}" in
    first:first-pass | first:needs-review | first:hold | second:approved | second:needs-review | second:hold) ;;
    first:* | second:*)
      printf 'state: refused\nshort: The %s review may not set %s.\nlabels: \n' "$review" "${verdict:-no verdict}"
      exit 1 ;;
    *) echo "sync-review: label needs --review first|second and --verdict" >&2; exit 2 ;;
  esac
fi

FORK_CONFIG_WHO="sync-review"
# shellcheck source=scripts/harden/fork-config.sh
. "${script_dir}/fork-config.sh"
fork_config_resolve UPSTREAM_REPO UPSTREAM_BRANCH HARDEN_BRANCH
SYNC_COOLDOWN_REPO="${FORK_REPO:-${SYNC_COOLDOWN_REPO:-}}"
[ -n "$target_ref" ] || target_ref="refs/remotes/origin/${HARDEN_BRANCH}"
cd_init

# Whether the space-separated list $1 has the word $2.
has() { case " $1 " in *" $2 "*) return 0 ;; *) return 1 ;; esac; }
untold() {
  printf 'state: unknown\nshort: %s\ndetail: %s\n' "$1" "$(cd_problem_text)"
  exit 2
}

# The pull request: SR_STATE, SR_HEAD, SR_REF, SR_REPO, SR_BASE, SR_FILES (how many files it
# changes) and SR_LABELS (its sync labels now, space-separated).
read_pull() {
  local out names
  out=$(cd_gh api "repos/${CD_REPO}/pulls/$1" --jq \
    '.state, .head.sha, .head.ref, (.head.repo.full_name // "-"), .base.ref, (.changed_files // -1), ([.labels[].name] | join(" "))') || return 2
  {
    read -r SR_STATE
    read -r SR_HEAD
    read -r SR_REF
    read -r SR_REPO
    read -r SR_BASE
    read -r SR_FILES
    read -r names
  } <<< "$out" || true
  if ! [[ "${SR_HEAD:-}" =~ ^[0-9a-f]{40}$ ]]; then
    cd_problem "pull request #$1 came back from GitHub in a shape this script does not know"
    return 2
  fi
  SR_LABELS=""
  for name in ${names:-}; do has "$SYNC_LABELS" "$name" && SR_LABELS="${SR_LABELS:+$SR_LABELS }$name"; done
  return 0
}

# Whether the pull request read is an open sync pull request of this repository into the
# working branch.
is_sync() {
  [ "$SR_STATE" = "open" ] && [ "$SR_BASE" = "$HARDEN_BRANCH" ] \
    && [ "$(cd_lower "$SR_REPO")" = "$(cd_lower "$CD_REPO")" ] \
    && case "$SR_REF" in "${SYNC_HEAD_PREFIX}"*) true ;; *) false ;; esac
}

# When each sync label of pull request $1 was last added, from its timeline: lines
# `<label> <seconds>`, only for labels whose last event is `labeled`.
label_times() {
  local events when event name s out=""
  events=$(cd_gh api --paginate "repos/${CD_REPO}/issues/$1/timeline?per_page=100" --jq \
    '.[] | select(.event == "labeled" or .event == "unlabeled") | "\(.created_at) \(.event) \(.label.name)"') || return 2
  # Oldest first: the last event of a label decides.
  while read -r when event name; do
    [ -n "$when" ] && has "$SYNC_LABELS" "$name" || continue
    if ! s=$(cd_epoch "$when"); then
      cd_problem "a label event of pull request #$1 has a time this script can't read (${when})"
      return 2
    fi
    out=$(grep -v "^${name} " <<< "$out" || true)
    [ "$event" != "labeled" ] || out="${out:+$out
}${name} ${s}"
  done <<< "$events"
  printf '%s\n' "$out" | grep -v '^$' || true
}
time_of() { sed -n "s/^$1 //p" <<< "$2" | head -n 1; }

# ---- pending ----------------------------------------------------------------------------
pending() {
  local rows now pr sha ref labels times v t newest needs why state="nothing" out=""
  rows=$(cd_gh api --paginate "repos/${CD_REPO}/pulls?state=open&base=${HARDEN_BRANCH}&per_page=100" --jq \
    ".[] | select(.head.ref | startswith(\"${SYNC_HEAD_PREFIX}\")) | \"\(.number) \(.head.sha) \(.head.ref) \([.labels[].name] | join(\",\"))\"") \
    || untold "The open sync pull requests could not be listed."
  if [ -z "$rows" ]; then
    printf 'state: nothing\nshort: No open sync pull request into %s.\n' "$HARDEN_BRANCH"
    return 0
  fi
  now=$(cd_now) || { cd_problem "the clock can't be read"; untold "The clock can't be read."; }
  while read -r pr sha ref labels; do
    [[ "$pr" =~ ^[0-9]+$ && "$sha" =~ ^[0-9a-f]{40}$ ]] || continue
    labels=" ${labels//,/ } "
    needs="" why=""
    if ! has "$labels" "$FIRST_PASS_LABEL" && ! has "$labels" "$APPROVED_LABEL" \
      && ! has "$labels" "$NEEDS_LABEL" && ! has "$labels" "$HOLD_LABEL"; then
      needs="first" why="no-label"
    elif ! has "$labels" "$APPROVED_LABEL" && ! has "$labels" "$NEEDS_LABEL" && ! has "$labels" "$HOLD_LABEL"; then
      needs="second" why="no-verdict"
    else
      times=$(label_times "$pr") || untold "The labels of #${pr} could not be read."
      cd_last_push "$ref" "$now" || untold "The pushes to ${ref} could not be read."
      newest=""
      for v in "$APPROVED_LABEL" "$NEEDS_LABEL" "$HOLD_LABEL"; do
        has "$labels" "$v" || continue
        t=$(time_of "$v" "$times")
        [ -n "$t" ] || t=0
        if [ -z "$newest" ] || [ "$t" -gt "$newest" ]; then newest="$t"; fi
      done
      if [ -z "$CD_PUSH_AT" ]; then
        needs="second" why="no-push-record"
      elif [ "$newest" -gt "$CD_PUSH_AT" ]; then
        needs="none" why="verdict-unchanged"
        if has "$labels" "$APPROVED_LABEL" && ! has "$labels" "$NEEDS_LABEL" && ! has "$labels" "$HOLD_LABEL"; then why="approved-unchanged"; fi
      elif has "$labels" "$APPROVED_LABEL" && ! has "$labels" "$HOLD_LABEL"; then
        needs="hold" why="approved-then-pushed"
      else
        needs="second" why="pushed-since-verdict"
      fi
    fi
    out="${out}pr: ${pr} ${sha} ${needs} ${why}
"
    case "$needs" in
      second | hold) state="review" ;;
      first) [ "$state" = "review" ] || state="waiting" ;;
    esac
  done <<< "$rows"
  printf 'state: %s\n%s' "$state" "$out"
  case "$state" in
    review) echo "short: A sync pull request needs the second review." ;;
    waiting) echo "short: The first review has not finished; the second review waits for it." ;;
    *) echo "short: No sync pull request to review." ;;
  esac
}

# ---- facts ------------------------------------------------------------------------------
# The quarantine helper's answer for commit $1: HELPER_STATE and HELPER_NEWEST.
ask_helper() {
  local out
  out=$(bash "${script_dir}/upstream-eligible.sh" check "$1" --target-ref "$target_ref" 2> /dev/null) || true
  HELPER_STATE=$(sed -n 's/^state: //p' <<< "$out" | head -n 1)
  HELPER_NEWEST=$(sed -n 's/^newest: //p' <<< "$out" | head -n 1)
  [ -n "$HELPER_STATE" ] || HELPER_STATE="unknown"
}

# Whether the tests ran on the head, from its test shards' check runs ($1: `<id> <status>
# <conclusion> <name>` lines): passed when every shard of the matrix (1 to its total, each once)
# completed with success and ran its test step with success; skipped when every test job was
# skipped (the tests were not run for this event); failed, running or missing otherwise
# (missing: no test job, a shard or its test step absent, or only some shards run). A skipped
# test job whose name is still the unexpanded matrix template (a draft's run, kept beside the
# shards of the run after it was marked ready on the same head) is set aside: it counts only
# when nothing else ran (skipped), and never stands in for a shard. Prints the word; returns 1
# when a job's steps could not be read (the word is then `unknown`).
test_result() {
  local id status conclusion name k n total="" seen="" count=0 skipped=0 passed=0 word="" steps step
  local templates=0
  while read -r id status conclusion name; do
    [ -n "$id" ] || continue
    if [ "$status $conclusion" = "completed skipped" ] && [[ "$name" == *'${{'* ]]; then
      templates=$((templates + 1))
      continue
    fi
    count=$((count + 1))
    case "$status $conclusion" in
      "completed success") ;;
      "completed skipped") skipped=$((skipped + 1)); continue ;;
      completed\ *) word="failed"; continue ;;
      *) [ "$word" = "failed" ] || word="running"; continue ;;
    esac
    if ! [[ "$name" =~ $TEST_SHARD_RE ]]; then
      [ -n "$word" ] || word="missing"
      continue
    fi
    k="${BASH_REMATCH[1]}" n="${BASH_REMATCH[2]}"
    if { [ -n "$total" ] && [ "$total" != "$n" ]; } || [ "$k" -gt "$n" ] || has "$seen" "$k"; then
      [ -n "$word" ] || word="missing"
      continue
    fi
    total="$n" seen="${seen:+$seen }$k"
    steps=$(cd_gh api "repos/${CD_REPO}/actions/jobs/${id}" --jq '.steps[] | "\(.status) \(.conclusion // "none") \(.name)"') \
      || { echo "unknown"; return 1; }
    step=$(grep " ${TEST_STEP}\$" <<< "$steps" | head -n 1 || true)
    case "$step" in
      completed\ success\ *) passed=$((passed + 1)) ;;
      "") [ -n "$word" ] || word="missing" ;;
      completed\ skipped\ *) [ -n "$word" ] || word="missing" ;;
      completed\ *) word="failed" ;;
      *) [ "$word" = "failed" ] || word="running" ;;
    esac
  done <<< "$1"
  if [ -n "$word" ]; then echo "$word"
  elif [ "$count" -eq 0 ] && [ "$templates" -gt 0 ]; then echo "skipped"
  elif [ "$count" -eq 0 ]; then echo "missing"
  elif [ "$skipped" -eq "$count" ]; then echo "skipped"
  elif [ "$skipped" -eq 0 ] && [ "$passed" -eq "$count" ] && [ "$passed" = "$total" ]; then echo "passed"
  else echo "missing"
  fi
}

facts() {
  local parents=() p eligibility shape="unknown" upstream="" paths files file touched="" workflows="" checks
  local tests="missing" shards="" times pushed="none" since="" t name block="" unknown=0 now
  read_pull "$number" || untold "Pull request #${number} could not be read."
  if ! is_sync; then
    printf 'state: not-a-sync\nshort: #%s is not an open sync pull request of %s into %s.\n' "$number" "$CD_REPO" "$HARDEN_BRANCH"
    exit 1
  fi
  if [ "$SR_HEAD" != "$head" ]; then
    printf 'state: head-moved\nshort: #%s is at %s, not %s: review the new head.\nhead: %s\n' "$number" "${SR_HEAD:0:8}" "${head:0:8}" "$SR_HEAD"
    exit 1
  fi
  printf 'head: %s\n' "$head"
  if p=$(cd_gh api "repos/${CD_REPO}/git/commits/${head}" --jq '.parents[].sha'); then
    read -r -a parents <<< "$(tr '\n' ' ' <<< "$p")"
  else
    unknown=1
  fi
  printf 'parents: %s\n' "${parents[*]:-}"

  # The quarantine: the head, or the first parent of a merge.
  ask_helper "$head"
  if [ "$HELPER_STATE" = "eligible" ]; then
    upstream="$head" shape="upstream"
  elif [ "$HELPER_STATE" = "not-eligible" ] && [ "${#parents[@]}" -eq 2 ]; then
    ask_helper "${parents[0]}"
    if [ "$HELPER_STATE" = "eligible" ]; then
      upstream="${parents[0]}"
      if git merge-base --is-ancestor "${parents[1]}" "$target_ref" 2> /dev/null; then
        shape="merge"
      else
        shape="wrong its second parent ${parents[1]:0:8} is not on ${HARDEN_BRANCH}"
      fi
    fi
  fi
  case "$HELPER_STATE" in
    eligible) eligibility="eligible ${upstream}" ;;
    not-eligible | rewritten) eligibility="$HELPER_STATE"; shape="wrong it brings no upstream commit out of quarantine" ;;
    *) eligibility="unknown ${HELPER_NEWEST}"; unknown=1 ;;
  esac
  printf 'eligibility: %s\nshape: %s\n' "$eligibility" "$shape"
  [ "$HELPER_STATE" = "eligible" ] || block="${block}blocking: the quarantine helper did not answer eligible (${eligibility% })
"
  case "$shape" in wrong*) block="${block}blocking: the head's shape is wrong: ${shape#wrong }
" ;; esac

  # The protected paths, from the working branch's own workflow file, and the files changed.
  paths=$(git show "${target_ref}:.github/workflows/upstream-sync-merge.yml" 2> /dev/null | sed -n 's/^  PROTECTED_PATHS: //p')
  # One `f` line per changed file (GitHub lists at most 3000; fewer than it counts can't be
  # told), and a `p` line for the old name of a renamed one.
  if [ -n "$paths" ] && files=$(cd_gh api --paginate "repos/${CD_REPO}/pulls/${number}/files?per_page=100" \
    --jq '.[] | "f \(.filename)", (.previous_filename // empty | "p \(.)")') \
    && [ "$SR_FILES" -ge 0 ] && [ "$(grep -c '^f ' <<< "$files" || true)" -ge "$SR_FILES" ]; then
    files=$(cut -c 3- <<< "$files")
    while read -r file; do
      [ -n "$file" ] || continue
      for p in $paths; do
        if [ "$file" = "${p%/}" ] || [[ "$file" == "${p%/}/"* ]]; then
          has "$touched" "$file" || touched="${touched:+$touched }$file"
          continue 2
        fi
      done
      [[ "$file" != .github/workflows/* ]] || has "$workflows" "$file" || workflows="${workflows:+$workflows }$file"
    done <<< "$files"
    printf 'protected: %s\nworkflows: %s\n' "${touched:-none}" "${workflows:-none}"
    [ -z "$touched" ] || block="${block}blocking: it changes protected paths: ${touched}
"
    [ -z "$workflows" ] || block="${block}blocking: it changes workflow files: ${workflows}
"
  else
    printf 'protected: unknown\nworkflows: unknown\n'
    unknown=1 block="${block}blocking: the protected paths or the changed files could not be read
"
  fi

  # CI on exactly this head, and whether every test shard ran its test step.
  if checks=$(cd_gh api --paginate "repos/${CD_REPO}/commits/${head}/check-runs?filter=latest&per_page=100" \
    --jq '.check_runs[] | "\(.id) \(.status) \(.conclusion // "none") \(.name)"'); then
    checks=$(grep -v " ${STATUS_CONTEXT}\$" <<< "$checks" || true)
    [ -n "$checks" ] || block="${block}blocking: the head has no checks
"
    while read -r p name; do
      [ -n "$p" ] || continue
      printf 'check: %s\n' "$name"
      case "$name" in
        completed\ success\ * | completed\ skipped\ * | completed\ neutral\ *) ;;
        completed\ *) block="${block}blocking: check failed: ${name}
" ;;
        *) block="${block}blocking: check not finished: ${name}
" ;;
      esac
      case "${name#* * }" in
        "$TEST_JOB_PREFIX"*) shards="${shards}${p} ${name}
" ;;
      esac
    done <<< "$checks"
    tests=$(test_result "$shards") || unknown=1
  else
    tests="unknown" unknown=1 block="${block}blocking: the checks could not be read
"
  fi
  printf 'tests: %s\n' "$tests"
  [ "$tests" = "passed" ] || block="${block}blocking: the tests did not run and pass on every shard of this head (${tests})
"

  # The labels with their times, and the last push.
  now=$(cd_now) || { cd_problem "the clock can't be read"; untold "The clock can't be read."; }
  if times=$(label_times "$number") && cd_last_push "$SR_REF" "$now"; then
    [ -z "$CD_PUSH_AT" ] || pushed="$(cd_time "$CD_PUSH_AT" iso) ${CD_PUSH_SHA}"
    for name in $SR_LABELS; do
      t=$(time_of "$name" "$times")
      printf 'label: %s %s\n' "$name" "$([ -n "$t" ] && cd_time "$t" iso || echo unknown)"
      if [ -z "$t" ] || [ -z "$CD_PUSH_AT" ] || [ "$t" -le "$CD_PUSH_AT" ]; then since="${since:+$since }$name"; fi
    done
    printf 'pushed: %s\npushed-since: %s\n' "$pushed" "${since:-none}"
    [ -z "$CD_PUSH_AT" ] && block="${block}blocking: GitHub has no record of a push to ${SR_REF}
"
    [ -z "$CD_PUSH_SHA" ] || [ "$CD_PUSH_SHA" = "$head" ] || block="${block}blocking: GitHub's newest push to ${SR_REF} is not this head yet
"
    # The first review's own proposal and the approval: blockers for the second review only.
    if [ "$review" != "first" ]; then
      has "$SR_LABELS" "$FIRST_PASS_LABEL" || block="${block}blocking: the first review did not propose approval (${FIRST_PASS_LABEL})
"
    fi
    for name in $since; do
      [ "$review" != "first" ] || continue
      case "$name" in
        "$FIRST_PASS_LABEL" | "$APPROVED_LABEL") block="${block}blocking: ${name} was added before the last push
" ;;
      esac
    done
  else
    printf 'pushed: unknown\npushed-since: unknown\n'
    unknown=1 block="${block}blocking: the labels or the pushes could not be read
"
  fi
  has "$SR_LABELS" "$HOLD_LABEL" && block="${block}blocking: ${HOLD_LABEL} is on
"
  has "$SR_LABELS" "$NEEDS_LABEL" && block="${block}blocking: ${NEEDS_LABEL} is on
"

  printf '%s' "$block"
  if [ "$unknown" = 1 ]; then
    printf 'state: unknown\nshort: Not every fact about #%s could be read; it can not be approved on this run.\ndetail: %s\n' "$number" "$(cd_problem_text)"
    exit 2
  elif [ -n "$block" ]; then
    printf 'state: blocked\nshort: #%s at %s may not be approved: see the blocking lines.\n' "$number" "${head:0:8}"
  else
    printf 'state: clear\nshort: #%s at %s: nothing in GitHub'"'"'s records stands against approving it.\n' "$number" "${head:0:8}"
  fi
}

# ---- label ------------------------------------------------------------------------------
refuse() {
  printf 'state: refused\nshort: %s\nlabels: %s\n' "$1" "${SR_LABELS:-}"
  exit 1
}

# The checks of the labels read last (SR_LABELS): asked before `facts` and again right before
# the write, so a label another review added meanwhile still refuses.
no_verdict_yet() {
  if has "$SR_LABELS" "$APPROVED_LABEL" || has "$SR_LABELS" "$NEEDS_LABEL" || has "$SR_LABELS" "$HOLD_LABEL"; then
    refuse "#${number} already has a verdict (${SR_LABELS}); labels only go up."
  fi
}
not_beside_hold() {
  if has "$SR_LABELS" "$HOLD_LABEL" || has "$SR_LABELS" "$NEEDS_LABEL"; then
    refuse "#${number} has ${SR_LABELS}; ${APPROVED_LABEL} is never put next to ${HOLD_LABEL} or ${NEEDS_LABEL} by a review."
  fi
}

# `facts` for review $1 must be clear; $2 starts the refusal. Then the pull request is read
# again, right before the label: the head must still be the one asked about.
facts_clear() {
  local out
  out=$(bash "${script_dir}/sync-review.sh" facts "$number" --head "$head" --review "$1" --target-ref "$target_ref") || true
  case "$(sed -n 's/^state: //p' <<< "$out")" in
    clear) ;;
    blocked | head-moved | not-a-sync) refuse "$2: $(grep -E '^(blocking|short):' <<< "$out" | sed 's/^[a-z]*: //' | tr '\n' ';' | sed 's/;$//')" ;;
    *) printf 'state: unknown\nshort: %s: the facts about #%s could not all be read.\ndetail: %s\nlabels: %s\n' \
      "$2" "$number" "$(sed -n 's/^detail: //p' <<< "$out")" "$SR_LABELS"
      exit 2 ;;
  esac
  read_pull "$number" || untold "Pull request #${number} could not be read again."
  [ "$SR_HEAD" = "$head" ] || refuse "#${number} moved to ${SR_HEAD:0:8} while it was looked at."
}

label() {
  local add remove=""
  case "$verdict" in
    first-pass) add="$FIRST_PASS_LABEL" ;;
    approved) add="$APPROVED_LABEL" ;;
    needs-review) add="$NEEDS_LABEL" ;;
    hold) add="$HOLD_LABEL" ;;
  esac
  read_pull "$number" || untold "Pull request #${number} could not be read."
  is_sync || refuse "#${number} is not an open sync pull request into ${HARDEN_BRANCH}."
  [ "$SR_HEAD" = "$head" ] || refuse "#${number} is at ${SR_HEAD:0:8}, not ${head:0:8}: something was pushed. Review the new head."
  case "$verdict" in
    first-pass)
      no_verdict_yet
      facts_clear first "Not proposed"
      no_verdict_yet ;;
    approved)
      not_beside_hold
      facts_clear second "Not approved"
      not_beside_hold ;;
    needs-review | hold) has "$SR_LABELS" "$APPROVED_LABEL" && remove="$APPROVED_LABEL" ;;
  esac
  if has "$SR_LABELS" "$add" && [ -z "$remove" ]; then
    printf 'state: unchanged\nshort: #%s already has %s.\nlabels: %s\n' "$number" "$add" "$SR_LABELS"
    return 0
  fi
  if [ "$add" = "$FIRST_PASS_LABEL" ] && ! cd_gh api "repos/${CD_REPO}/labels/${FIRST_PASS_LABEL}" --jq .name > /dev/null; then
    gh label create "$FIRST_PASS_LABEL" --repo "$CD_REPO" --color c5def5 \
      --description "First sync review: would approve. Not an approval." 2> "$CD_TMP/label.log" \
      || { cd_problem "$(head -n 1 "$CD_TMP/label.log")"; untold "The label ${FIRST_PASS_LABEL} could not be created."; }
  fi
  if ! gh pr edit "$number" --repo "$CD_REPO" --add-label "$add" ${remove:+--remove-label "$remove"} > /dev/null 2> "$CD_TMP/edit.log"; then
    cd_problem "$(head -n 1 "$CD_TMP/edit.log")"
    untold "The labels of #${number} could not be changed."
  fi
  # GitHub's label call has no head condition, and the read before it can't rule out a push in
  # between: the pull request is read once more, after the write.
  if ! read_pull "$number"; then
    case "$verdict" in
      first-pass | approved)
        # Which head the label reached can't be told: it is taken off again, failing closed.
        if ! gh pr edit "$number" --repo "$CD_REPO" --remove-label "$add" > /dev/null 2> "$CD_TMP/edit.log"; then
          cd_problem "$(head -n 1 "$CD_TMP/edit.log")"
          untold "Pull request #${number} could not be read after the label, and ${add} could not be taken off again: it may be on a head nobody reviewed. Take ${add} off by hand."
        fi
        untold "Pull request #${number} could not be read after the label; ${add} was taken off again. Set it again once the pull request can be read." ;;
      *) untold "Pull request #${number} could not be read after the label, so it can't be told which head ${add} reached; it stays on." ;;
    esac
  fi
  if [ "$SR_HEAD" != "$head" ]; then
    case "$verdict" in
      first-pass | approved)
        # The label is the only thing this call takes back: on a head nobody reviewed it would
        # read as a verdict.
        if ! gh pr edit "$number" --repo "$CD_REPO" --remove-label "$add" > /dev/null 2> "$CD_TMP/edit.log"; then
          cd_problem "$(head -n 1 "$CD_TMP/edit.log")"
          untold "#${number} moved to ${SR_HEAD} while ${add} was written, and ${add} could not be taken off again: it may be on a head nobody reviewed. Take ${add} off by hand."
        fi
        read_pull "$number" || true
        refuse "#${number} moved to ${SR_HEAD} while the label was written; ${add} was taken off again. Review the new head." ;;
      *)
        printf 'state: labelled\nshort: #%s at %s: %s%s.\nmoved: the head moved from %s to %s while the label was written; %s stays on the new head.\nlabels: %s\n' \
          "$number" "${SR_HEAD:0:8}" "$add" "${remove:+, ${remove} taken off}" "$head" "$SR_HEAD" "$add" "$SR_LABELS"
        return 0 ;;
    esac
  fi
  printf 'state: labelled\nshort: #%s at %s: %s%s.\nlabels: %s\n' "$number" "${SR_HEAD:0:8}" "$add" "${remove:+, ${remove} taken off}" "$SR_LABELS"
}

case "$mode" in
  pending) pending ;;
  facts) facts ;;
  label) label ;;
esac
