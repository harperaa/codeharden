#!/bin/bash
# TEMPORARY (removed before review): start the e2e server once and, when it is not ready in
# 75 seconds, write a Node diagnostic report to see where it waits on the Linux runner.
set -u
base=$(mktemp -d)
start=$(date +%s)
node --report-on-signal --report-signal=SIGUSR2 --report-directory="$base" \
  --import tsx apps/web/e2e/support/start-server.ts --home "$base/home" --port 0 \
  < /dev/null > "$base/out.log" 2>&1 &
pid=$!
ready=no
while kill -0 "$pid" 2>/dev/null && [ $(( $(date +%s) - start )) -lt 75 ]; do
  if grep -q CODEDEN_E2E_READY "$base/out.log"; then ready=yes; break; fi
  sleep 1
done
echo "probe: ready=$ready after $(( $(date +%s) - start ))s; alive=$(kill -0 "$pid" 2>/dev/null && echo yes || echo no)"
echo "--- server output ---"
cat "$base/out.log"
if [ "$ready" = no ] && kill -0 "$pid" 2>/dev/null; then
  kill -USR2 "$pid"
  sleep 5
  for report in "$base"/report.*.json; do
    echo "--- javascriptStack ---"
    jq '.javascriptStack' "$report"
    echo "--- nativeStack (top) ---"
    jq '.nativeStack[:25]' "$report"
    echo "--- libuv handles ---"
    jq '[.libuv[] | {type, is_active, details: (.address // .localEndpoint // .filename // null)}]' "$report"
  done
fi
kill "$pid" 2>/dev/null
pkill -f "$base/home" 2>/dev/null
exit 0
