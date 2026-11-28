# The quarantine of upstream commits, as functions: had an upstream commit been on upstream's
# branch for QUARANTINE_HOURS at a moment T? T is now (which commit may be synced, may an open
# pull request be merged) or the moment a pull request was merged (may a release ship it).
# docs/codeharden-sync-cooldown.md has all of it.
#
# Sourced by scripts/harden/sync-cooldown.sh, never run, and the only place that reads GitHub's
# record of upstream's branch. Everything that asks about the one wait asks these functions:
#   - upstream-eligible.sh: which upstream commit may be synced now;
#   - sync-cooldown.sh's rule: may a sync pull request be merged now, and had it waited when it
#     was merged (sync-merge.sh, the status on the pull request, release.sh, the waiver);
#   - sync-mirror.sh: how far the mirror branch may move.
#
# It asks GitHub two things about upstream's branch, both metadata, and compares commit ids
# with what this clone already has:
#   - where the branch is now:         GET /repos/<upstream>/git/ref/heads/<branch>
#   - when each update of it happened: GET /repos/<upstream>/activity?ref=refs/heads/<branch>
# It downloads no file of upstream's, starts no transfer of git objects and runs nothing.
#
# How old a commit is. Not its author or committer date: whoever makes a commit writes those,
# so a backdated commit would pass. What counts is when GitHub recorded the update of
# upstream's branch that brought the commit there (the activity's `timestamp`). The newest
# update that was QUARANTINE_HOURS old or older at T left the branch at one commit; that
# commit and everything in its history had been public on the branch at least that long at T.
# It is the newest commit out of quarantine at T, whether or not it is still the tip.
#
# When the answer is not a yes:
#   - Anything but an ordinary push in the QUARANTINE_HOURS before T (a forced push, the branch
#     deleted or created) means the history was rewritten: nothing was out of quarantine at T.
#   - When GitHub can't be asked, answers in a shape this file does not know, has no update old
#     enough on record, or its record does not fit together (it is not at the branch's tip, or
#     an update is missing between two others), it can't be told. Never treat that as a yes.
#
#   uq_at <moment> [now]  reads the record and evaluates it at that moment (seconds since
#                       1970); `now` says the moment is the present, when every update on record
#                       counts. Returns 2 when it can't be told (cd_problem says why), else 0 and
#                       sets
#     UQ_STATE      `ok`, or `rewritten` (UQ_REWRITE is the index of the update that did it)
#     UQ_NEWEST     the newest commit out of quarantine at the moment; empty when rewritten
#     UQ_PUSHED_AT  when GitHub recorded the update that left the branch at UQ_NEWEST
#     UQ_NEXT_AT    when the next commit came (or comes) out; empty when none was waiting
#     UQ_WAITING    how many updates were inside the quarantine at the moment
#     UQ_TIP        where upstream's branch is now
#     UQ_AT, UQ_TYPE, UQ_BEFORE, UQ_AFTER, UQ_N: the updates read, newest first; UQ_FIRST is
#                   the first of them at or before the moment, UQ_OLD the first one out of
#                   quarantine
#   uq_holds <commit>   after uq_at: 0 when the commit was out of quarantine (it is UQ_NEWEST or
#                       in its history), 1 when not, 2 when that can't be told here (UQ_NEWEST is
#                       not in this clone)
#   uq_comes_out <commit>  after uq_at: sets UQ_OUT_AT to when the commit came (or comes) out
#                       of quarantine, from the oldest update inside it that has the commit;
#                       empty when no such update is in this clone
#
# Which upstream: UPSTREAM_REPO and UPSTREAM_BRANCH, as the caller resolved them from the fork's
# configuration (scripts/harden/fork-config.sh). The number of hours: QUARANTINE_HOURS in
# sync-cooldown.sh, a whole number; anything else is a problem, never zero. The clock is the
# caller's (cd_now). No option and no variable shortens the wait.

# A GitHub owner/repo and a branch name, as fork-config.sh checks them.
uq_valid_repo() { [[ "$1" =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?/[A-Za-z0-9._-]+$ ]]; }
uq_valid_branch() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] && [[ "$1" != *..* ]]; }

# The quarantine in seconds. A missing, empty or malformed number of hours is a problem, so
# that no caller ever computes a wait of zero.
uq_span() {
  if ! [[ "${QUARANTINE_HOURS:-}" =~ ^[1-9][0-9]{0,3}$ ]]; then
    cd_problem "QUARANTINE_HOURS (scripts/harden/sync-cooldown.sh) is not a whole number of hours, so no commit can be shown to be out of quarantine"
    return 2
  fi
  echo $((QUARANTINE_HOURS * 3600))
}

uq_ordinary() {
  case "$1" in push | pr_merge | merge_queue_merge) return 0 ;; *) return 1 ;; esac
}

# Where upstream's branch is now: sets UQ_TIP.
uq_read_tip() {
  local out ref="" type="" sha=""
  out=$(cd_gh api "repos/${UPSTREAM_REPO}/git/ref/heads/${UPSTREAM_BRANCH}" --jq '"\(.ref) \(.object.type) \(.object.sha)"') || return 2
  read -r ref type sha <<< "$out" || true
  if [ "$ref" != "refs/heads/${UPSTREAM_BRANCH}" ] || [ "$type" != "commit" ] || ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    cd_problem "the branch ${UPSTREAM_BRANCH} of ${UPSTREAM_REPO} came back from GitHub in a shape this script does not know"
    return 2
  fi
  UQ_TIP="$sha"
}

# The updates of upstream's branch as GitHub recorded them, newest first, into UQ_AT (seconds),
# UQ_TYPE, UQ_BEFORE and UQ_AFTER; UQ_N is how many. $1 = page: the newest hundred. $1 = week,
# month, quarter or year: every one of that period, for a branch with more than a hundred
# updates since the moment's quarantine began. Each field is checked before it is used: what
# GitHub returns is data.
UQ_ROW='.[] | "\(.timestamp) \(.activity_type) \(.before) \(.after) \(.ref)"'
uq_read_rows() {
  local rows when type before after ref extra s last=""
  if [ "$1" = "page" ]; then
    rows=$(cd_gh api --method GET "repos/${UPSTREAM_REPO}/activity" -f "ref=refs/heads/${UPSTREAM_BRANCH}" \
      -f direction=desc -f per_page=100 --jq "$UQ_ROW") || return 2
  else
    rows=$(cd_gh api --paginate --method GET "repos/${UPSTREAM_REPO}/activity" -f "ref=refs/heads/${UPSTREAM_BRANCH}" \
      -f direction=desc -f per_page=100 -f "time_period=$1" --jq "$UQ_ROW") || return 2
  fi
  UQ_N=0
  UQ_AT=() UQ_TYPE=() UQ_BEFORE=() UQ_AFTER=()
  while read -r when type before after ref extra; do
    [ -n "$when" ] || continue
    if ! s=$(cd_epoch "$when") || ! [[ "$type" =~ ^[a-z_]+$ && "$before" =~ ^[0-9a-f]{40}$ && "$after" =~ ^[0-9a-f]{40}$ ]] \
      || [ "$ref" != "refs/heads/${UPSTREAM_BRANCH}" ] || [ -n "$extra" ]; then
      cd_problem "an update of ${UPSTREAM_BRANCH} (${UPSTREAM_REPO}) came back from GitHub in a shape this script does not know"
      return 2
    fi
    if [ -n "$last" ] && [ "$s" -gt "$last" ]; then
      cd_problem "GitHub's record of ${UPSTREAM_BRANCH} (${UPSTREAM_REPO}) did not come back newest first"
      return 2
    fi
    last="$s"
    UQ_AT[UQ_N]="$s" UQ_TYPE[UQ_N]="$type" UQ_BEFORE[UQ_N]="$before" UQ_AFTER[UQ_N]="$after"
    UQ_N=$((UQ_N + 1))
  done <<< "$rows"
}

# The rule, at moment $1. UQ_TIP is read first unless the caller already has it.
uq_at() {
  local moment="$1" live="${2:-}" span cutoff scope i k broken="" where
  UQ_STATE="" UQ_NEWEST="" UQ_PUSHED_AT="" UQ_NEXT_AT="" UQ_WAITING=0 UQ_REWRITE="" UQ_FIRST=0 UQ_OLD=0
  span=$(uq_span) || return 2
  if ! uq_valid_repo "${UPSTREAM_REPO:-}" || ! uq_valid_branch "${UPSTREAM_BRANCH:-}"; then
    cd_problem "the fork's configuration could not be read (UPSTREAM_REPO, UPSTREAM_BRANCH), so there is no upstream to ask"
    return 2
  fi
  if ! [[ "$moment" =~ ^[0-9]+$ ]]; then
    cd_problem "the moment to evaluate the quarantine at can't be read (${moment})"
    return 2
  fi
  where="${UPSTREAM_BRANCH} (${UPSTREAM_REPO})"
  cutoff=$((moment - span))
  [ -n "${UQ_TIP:-}" ] || uq_read_tip || return 2

  for scope in page week month quarter year; do
    uq_read_rows "$scope" || return 2
    if [ "$UQ_N" = 0 ]; then
      cd_problem "GitHub has no record of an update of ${where}"
      return 2
    fi
    if [ "${UQ_AFTER[0]}" != "$UQ_TIP" ]; then
      cd_problem "GitHub's record of ${where} is not at the branch's tip (the tip is ${UQ_TIP}, the newest update on record ends at ${UQ_AFTER[0]}); ask again in a few minutes"
      return 2
    fi
    # For a moment in the past, the updates after it don't count; i ends at the first one at
    # or before it. Now, every update counts, also one stamped a little ahead of this clock.
    i=0
    if [ "$live" != "now" ]; then
      while [ "$i" -lt "$UQ_N" ] && [ "${UQ_AT[$i]}" -gt "$moment" ]; do i=$((i + 1)); done
    fi
    UQ_FIRST="$i"
    # The updates inside the quarantine, newest first; i ends at the newest one outside it.
    broken="" UQ_REWRITE=""
    while [ "$i" -lt "$UQ_N" ] && [ "${UQ_AT[$i]}" -gt "$cutoff" ]; do
      if ! uq_ordinary "${UQ_TYPE[$i]}" && [ -z "$UQ_REWRITE" ]; then UQ_REWRITE="$i"; fi
      # Each update starts where the one before it ended, or one is missing from the record.
      k=$((i + 1))
      if [ "$k" -lt "$UQ_N" ] && [ "${UQ_BEFORE[$i]}" != "${UQ_AFTER[$k]}" ] && [ -z "$broken" ]; then broken="$i"; fi
      i="$k"
    done
    if [ -n "$UQ_REWRITE" ]; then
      UQ_STATE="rewritten"
      UQ_NEXT_AT=$((UQ_AT[UQ_REWRITE] + span))
      return 0
    fi
    if [ "$i" -lt "$UQ_N" ]; then break; fi
    # Every update read is newer than the quarantine: a busy branch, or a moment long ago.
    # A page that is not full is the whole record; a longer period may reach further back.
    if [ "$scope" = "page" ] && [ "$UQ_N" -lt 100 ]; then i=""; break; fi
    if [ "$scope" = "year" ]; then i=""; fi
  done
  if [ -z "$i" ]; then
    if [ "$live" = "now" ]; then
      cd_problem "GitHub's record of ${where} has no update that is ${QUARANTINE_HOURS} hours old or older, so no commit can be shown to have been there that long"
    else
      cd_problem "GitHub's record of ${where} has no update that was ${QUARANTINE_HOURS} hours old or older at $(cd_time "$moment"), so no commit can be shown to have been there that long by then"
    fi
    return 2
  fi
  if [ -n "$broken" ]; then
    cd_problem "GitHub's record of ${where} does not fit together: the update of $(cd_time "${UQ_AT[$broken]}") does not start where the one before it ended"
    return 2
  fi
  UQ_STATE="ok" UQ_OLD="$i" UQ_NEWEST="${UQ_AFTER[$i]}" UQ_PUSHED_AT="${UQ_AT[$i]}" UQ_WAITING=$((i - UQ_FIRST))
  if [ "$i" -gt 0 ]; then UQ_NEXT_AT=$((UQ_AT[i - 1] + span)); fi
}

# Whether commit $1 was out of quarantine at the moment uq_at evaluated.
uq_holds() {
  [ "$UQ_STATE" = "ok" ] || return 1
  [ "$1" != "$UQ_NEWEST" ] || return 0
  if ! git cat-file -e "${UQ_NEWEST}^{commit}" 2> /dev/null; then
    cd_problem "the newest commit out of quarantine (${UQ_NEWEST}) is not in this clone, so its history can't be read. Take exactly that commit by its id from upstream (it is out of quarantine, nothing newer is) and ask again"
    return 2
  fi
  git cat-file -e "$1^{commit}" 2> /dev/null && git merge-base --is-ancestor "$1" "$UQ_NEWEST" 2> /dev/null
}

# When commit $1 came (or comes) out of quarantine: the oldest update inside the quarantine
# whose commit has it, plus the quarantine. Sets UQ_OUT_AT; empty when none is in this clone.
uq_comes_out() {
  local k span
  UQ_OUT_AT=""
  span=$(uq_span) || return 0
  k=$((UQ_FIRST))
  while [ "$k" -lt "$UQ_OLD" ]; do
    if [ "${UQ_AFTER[$k]}" = "$1" ] || { git cat-file -e "${UQ_AFTER[$k]}^{commit}" 2> /dev/null \
      && git merge-base --is-ancestor "$1" "${UQ_AFTER[$k]}" 2> /dev/null; }; then
      UQ_OUT_AT=$((UQ_AT[k] + span))
    fi
    k=$((k + 1))
  done
}
