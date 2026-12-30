#!/usr/bin/env bash
# Starts CodeHarden the way a person does the first time, `npx <package>`, and stops it again:
# in a new temporary home, on a port of its own, without a browser. The Release CodeHarden
# workflow (.github/workflows/harden-release.yml) runs it twice: on the packed tarball before
# anything is published, and on the published version at the end.
#
#   bash scripts/harden/release-start-check.sh <spec> <command> <version>
#
#   spec      what npx installs: `codeharden@2026.105.518`, or the path of a .tgz
#   command   the package's command (its name without the scope)
#   version   the CodeHarden version it must report: `2026.0105.0518`
#
# It uses no sign-in and reads only the public registry.
set -euo pipefail

spec="${1:?spec}"
command="${2:?command}"
version="${3:?version}"
port="${START_CHECK_PORT:-4793}"
seconds="${START_CHECK_SECONDS:-120}"

work=$(mktemp -d)
server=""
# npx looks at the project it is run in first; an empty folder has none.
cd "$work"
run() {
  CODEDEN_UPDATE_CHECK=0 CODEDEN_GITHUB_SYNC=0 \
    npx --yes --registry https://registry.npmjs.org --package "$spec" -- "$command" "$@"
}
cleanup() {
  run stop --home "$work/home" > /dev/null 2>&1 || true
  [ -z "$server" ] || kill "$server" 2> /dev/null || true
  rm -rf "$work" || true
}
trap cleanup EXIT

line=$(run --version)
echo "$line"
case "$line" in
  *" ${version} "*) ;;
  *) echo "::error::${spec} reports \"${line}\", not version ${version}"; exit 1 ;;
esac

run --home "$work/home" --port "$port" --no-open > "$work/server.log" 2>&1 &
server=$!
healthy=0
for _ in $(seq 1 "$seconds"); do
  if curl -sf --max-time 5 "http://127.0.0.1:${port}/api/health" > "$work/health.json"; then
    healthy=1
    break
  fi
  kill -0 "$server" 2> /dev/null || break
  sleep 1
done
if [ "$healthy" = 0 ] || ! grep -q '"ok":true' "$work/health.json"; then
  echo "::error::${spec} did not start within ${seconds} s"
  cat "$work/server.log"
  exit 1
fi
# The page a person sees, with the install's own token.
token=$(tr -d '\r\n' < "$work/home/install-token")
curl -sf --max-time 10 -H "cookie: codeden_token_${port}=${token}" "http://127.0.0.1:${port}/" > "$work/index.html"
if ! grep -q '<title>' "$work/index.html"; then
  echo "::error::${spec} started, but does not serve its page"
  exit 1
fi
echo "npx ${spec} starts, answers and serves its page."
