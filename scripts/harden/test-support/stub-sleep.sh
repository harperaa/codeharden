#!/usr/bin/env bash
# A stand-in for `sleep` in the sync-merge tests (SYNC_MERGE_SLEEP): it never waits. Each call
# is written to $GH_STATE/sleeps, and GitHub moves on instead: the answers the test put in
# $GH_STATE/steps/<n>/ (cooldown.mjs, `afterSleep(n, ...)`) are copied over the stub gh's own
# after the n-th pause.
set -euo pipefail
state="${GH_STATE:?}"
printf '%s\n' "${1:-}" >> "$state/sleeps"
n=$(wc -l < "$state/sleeps" | tr -d ' ')
if [ -d "$state/steps/$n" ]; then
  cp -R "$state/steps/$n/." "$state/"
fi
