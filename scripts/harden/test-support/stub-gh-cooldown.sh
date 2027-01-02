#!/usr/bin/env bash
# A stand-in for `gh` in the cooldown tests: GitHub's answers are JSON files in $GH_STATE
# (test-support/cooldown.mjs writes them), every call is written to $GH_STATE/log, and a
# call's own `--jq` filter is applied with the real `jq`. It knows only the calls the
# cooldown scripts make. A line in $GH_STATE/fail is a pattern: a call whose
# "<method> <path>" matches it fails the way a GitHub outage does.
#
# Lists come in pages, as GitHub's do: `per_page` entries (30 unless the call says otherwise),
# the page the call names, and every page only with `--paginate`, where the filter is applied
# to each page by itself.
set -euo pipefail
state="${GH_STATE:?}"
# One line for each call, whatever its filter looks like.
printf '%s\n' "$(printf '%s' "$*" | tr '\n' ' ')" >> "$state/log"

# `gh pr merge`: nothing is merged; the call is written to $GH_STATE/merges, and it fails the
# way GitHub refuses one when a line of $GH_STATE/fail matches "MERGE".
if [ "${1:-}" = "pr" ] && [ "${2:-}" = "merge" ]; then
  if [ -f "$state/fail" ] && grep -qx "MERGE" "$state/fail"; then
    echo "gh: Pull request is not mergeable (HTTP 405)" >&2
    exit 1
  fi
  printf '%s\n' "$*" >> "$state/merges"
  exit 0
fi
# `gh pr edit <n> --repo <r> --add-label <a> [--remove-label <b>]`: the labels of
# pulls/<n>.json change, the timeline gets the events (at the test's clock), and the call is
# written to $GH_STATE/edits. A line "EDIT" in $GH_STATE/fail makes it fail; "EDIT-REMOVE" only
# a call that takes a label off and adds none.
if [ "${1:-}" = "pr" ] && [ "${2:-}" = "edit" ]; then
  if [ -f "$state/fail" ] && grep -qx "EDIT" "$state/fail"; then
    echo "gh: could not add label (HTTP 502)" >&2
    exit 1
  fi
  number="$3" add="" remove=""
  shift 3
  while [ $# -gt 0 ]; do
    case "$1" in
      --repo) shift ;;
      --add-label) add="$2"; shift ;;
      --remove-label) remove="$2"; shift ;;
      *) echo "stub gh: unexpected argument $1" >&2; exit 2 ;;
    esac
    shift
  done
  # "EDIT-REMOVE" in $GH_STATE/fail fails only a call that takes a label off and adds none.
  if [ -z "$add" ] && [ -f "$state/fail" ] && grep -qx "EDIT-REMOVE" "$state/fail"; then
    echo "gh: could not remove label (HTTP 502)" >&2
    exit 1
  fi
  if [ -n "$add" ] && [ ! -f "$state/labels/${add}.json" ]; then
    echo "could not add label: '${add}' not found" >&2
    exit 1
  fi
  when="${SYNC_COOLDOWN_NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
  pull="$state/pulls/${number}.json"
  jq --arg add "$add" --arg remove "$remove" \
    '.labels |= ([.[] | select(.name != $remove and .name != $add)] + (if $add == "" then [] else [{name: $add}] end))' \
    "$pull" > "$pull.new" && mv "$pull.new" "$pull"
  timeline="$state/timeline/${number}.json"
  mkdir -p "$state/timeline"
  [ -f "$timeline" ] || echo '[]' > "$timeline"
  jq --arg add "$add" --arg remove "$remove" --arg when "$when" \
    '. + (if $remove == "" then [] else [{event: "unlabeled", created_at: $when, label: {name: $remove}}] end)
       + (if $add == "" then [] else [{event: "labeled", created_at: $when, label: {name: $add}}] end)' \
    "$timeline" > "$timeline.new" && mv "$timeline.new" "$timeline"
  printf '%s\n' "$number add=${add} remove=${remove}" >> "$state/edits"
  exit 0
fi
# `gh label create <name> ...`: the repository has the label from then on.
if [ "${1:-}" = "label" ] && [ "${2:-}" = "create" ]; then
  mkdir -p "$state/labels"
  jq -n --arg name "$3" '{name: $name}' > "$state/labels/$3.json"
  printf '%s\n' "$3" >> "$state/labels-created"
  exit 0
fi
# The release workflow's runs (release.sh --publish): `gh run list` answers from
# $GH_STATE/release-runs.json with the call's own filter; `gh run rerun` and `gh workflow run`
# start nothing and are written to $GH_STATE/started. A line "RERUN", "START" or "RUNS" in
# $GH_STATE/fail makes that call fail.
case "${1:-} ${2:-}" in
  "run list" | "run rerun" | "workflow run")
    case "$2" in list) name=RUNS ;; rerun) name=RERUN ;; *) name=START ;; esac
    if [ -f "$state/fail" ] && grep -qx "$name" "$state/fail"; then
      echo "gh: HTTP 502" >&2
      exit 1
    fi
    if [ "$name" != "RUNS" ]; then
      printf '%s\n' "$*" >> "$state/started"
      exit 0
    fi
    runs='[]'
    if [ -f "$state/release-runs.json" ]; then runs=$(cat "$state/release-runs.json"); fi
    while [ $# -gt 0 ]; do
      if [ "$1" = "--jq" ]; then printf '%s' "$runs" | jq -r "$2"; exit 0; fi
      shift
    done
    exit 2
    ;;
esac
[ "${1:-}" = "api" ] || { echo "stub gh: unexpected call: $*" >&2; exit 2; }
shift
method="GET" path="" filter="" fields="" paginate=0
while [ $# -gt 0 ]; do
  case "$1" in
    --method) method="$2"; shift ;;
    --jq) filter="$2"; shift ;;
    -f) fields="${fields}$2
"; shift ;;
    --paginate) paginate=1 ;;
    repos/*) path="$1" ;;
    *) echo "stub gh: unexpected argument $1" >&2; exit 2 ;;
  esac
  shift
done
field() { printf '%s' "$fields" | sed -n "s/^$1=//p" | head -n 1; }

if [ -f "$state/fail" ]; then
  while IFS= read -r pattern; do
    if [ -n "$pattern" ] && [[ "$method $path" =~ $pattern ]]; then
      echo "gh: Bad Gateway (HTTP 502)" >&2
      exit 1
    fi
  done < "$state/fail"
fi

rest="${path#repos/*/*/}"
# The answer is a file, or what GitHub says when there is nothing ($2), or a 404.
answer() {
  if [ -f "$state/$1" ]; then cat "$state/$1"; elif [ $# -gt 1 ]; then printf '%s' "$2"; else
    echo "gh: Not Found (HTTP 404)" >&2
    exit 1
  fi
}

case "$method $rest" in
  "GET pulls?state=open"*) body=$(answer open-pulls.json '[]') ;;
  "GET pulls") body=$(answer closed-pulls.json '[]') ;;
  "GET pulls/"*)
    pull="${rest#pulls/}"
    pull="${pull%%\?*}"
    # The k-th read of pulls/<n> first takes on-read/<n>/<k>.json, when there is one: the pull
    # request changes between two reads (a label another review added, say).
    if [[ "$pull" =~ ^[0-9]+$ ]]; then
      mkdir -p "$state/reads"
      echo x >> "$state/reads/$pull"
      k=$(wc -l < "$state/reads/$pull" | tr -d ' ')
      [ ! -f "$state/on-read/$pull/$k.json" ] || cp "$state/on-read/$pull/$k.json" "$state/pulls/$pull.json"
      # on-read/<n>/<k>.fail: that read fails, as in an outage.
      if [ -f "$state/on-read/$pull/$k.fail" ]; then
        echo "gh: Bad Gateway (HTTP 502)" >&2
        exit 1
      fi
    fi
    body=$(answer "pulls/${pull}.json") ;;
  "GET issues/"*/timeline*)
    number="${rest#issues/}"
    body=$(answer "timeline/${number%%/*}.json" '[]') ;;
  "GET activity")
    ref=$(field ref)
    branch="${ref#refs/heads/}"
    body=$(answer "activity/${branch//\//__}.json" '[]')
    # `time_period`: only the activity of the past day, week, month, quarter or year, counted
    # back from the test's clock (SYNC_COOLDOWN_NOW) when it has one.
    period=$(field time_period)
    if [ -n "$period" ]; then
      case "$period" in
        day) days=1 ;; week) days=7 ;; month) days=30 ;; quarter) days=90 ;; year) days=365 ;;
        *) echo "stub gh: unknown time_period $period" >&2; exit 2 ;;
      esac
      now=$(jq -rn --arg t "${SYNC_COOLDOWN_NOW:-}" 'if $t == "" then now | floor else ($t | fromdateiso8601) end')
      body=$(jq -c --argjson from "$((now - days * 86400))" '[.[] | select((.timestamp | fromdateiso8601) >= $from)]' <<< "$body")
    fi ;;
  "GET git/ref/heads/"*)
    branch="${rest#git/ref/heads/}"
    body=$(answer "refs/${branch//\//__}.json") ;;
  "GET commits/"*/pulls)
    sha="${rest#commits/}"
    sha="${sha%/pulls}"
    if [ -f "$state/not-pushed" ] && grep -qx "$sha" "$state/not-pushed"; then
      echo "gh: No commit found for SHA: ${sha} (HTTP 422)" >&2
      exit 1
    fi
    body=$(answer "commit-pulls/${sha}.json" '[]') ;;
  "GET commits/"*/check-runs*)
    sha="${rest#commits/}"
    body=$(answer "check-runs/${sha%%/*}.json" '{"check_runs":[]}') ;;
  "GET commits/"*/statuses)
    sha="${rest#commits/}"
    body=$(answer "statuses/${sha%/statuses}.json" '[]') ;;
  "POST statuses/"*)
    sha="${rest#statuses/}"
    mkdir -p "$state/statuses"
    new=$(jq -n --arg state "$(field state)" --arg context "$(field context)" \
      --arg description "$(field description)" --arg url "$(field target_url)" \
      '{state: $state, context: $context, description: $description, target_url: $url}')
    old=$(answer "statuses/${sha}.json" '[]')
    # Newest first, as GitHub lists them.
    jq -n --argjson new "$new" --argjson old "$old" '[$new] + $old' > "$state/statuses/${sha}.json"
    printf '%s %s\n' "$sha" "$(jq -c . <<< "$new")" >> "$state/posted"
    body="$new" ;;
  "GET git/commits/"*) body=$(answer "git-commits/${rest#git/commits/}.json") ;;
  "GET actions/jobs/"*) body=$(answer "jobs/${rest#actions/jobs/}.json") ;;
  "GET labels/"*) body=$(answer "labels/${rest#labels/}.json") ;;
  "GET actions/workflows/sync-waiver.yml/runs") body=$(answer waiver-runs.json '{"workflow_runs":[]}') ;;
  "GET actions/runs/"*/approvals)
    id="${rest#actions/runs/}"
    body=$(answer "approvals/${id%/approvals}.json" '[]') ;;
  "GET environments/sync-waiver") body=$(answer environment.json) ;;
  "GET environments/sync-waiver/deployment-branch-policies"*) body=$(answer branch-policies.json) ;;
  *) echo "stub gh: unexpected call: $method $path" >&2; exit 2 ;;
esac

show() { if [ -n "$filter" ]; then jq -r "$filter" <<< "$1"; else printf '%s\n' "$1"; fi; }
if [ "$method" != "GET" ] || ! jq -e 'type == "array" or (type == "object" and has("workflow_runs"))' <<< "$body" > /dev/null; then
  show "$body"
  exit 0
fi
per=$(field per_page)
[ -n "$per" ] || per=$(printf '%s' "$path" | sed -n 's/.*[?&]per_page=\([0-9]*\).*/\1/p')
[ -n "$per" ] || per=30
page=$(field page)
[ -n "$page" ] || page=1
# One page of a list, or of the list inside the answer.
slice() {
  jq -c --argjson per "$per" --argjson page "$1" \
    'def cut: .[(($page - 1) * $per):($page * $per)]; if type == "array" then cut else .workflow_runs |= cut end' <<< "$body"
}
count() { jq 'if type == "array" then length else (.workflow_runs | length) end' <<< "$1"; }
if [ "$paginate" = 0 ]; then
  show "$(slice "$page")"
  exit 0
fi
while :; do
  part=$(slice "$page")
  if [ "$(count "$part")" = 0 ] && [ "$page" != 1 ]; then break; fi
  show "$part"
  [ "$(count "$part")" = "$per" ] || break
  page=$((page + 1))
done
