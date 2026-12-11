#!/usr/bin/env bash
# Starts the Linux desktop builds the way a person does, and requires each to come up and to
# quit (Linux only; .github/workflows/harden-desktop.yml runs it after packaging, before the
# installers are uploaded). It starts, one after the other:
#
#   - the unpacked app (release/linux-unpacked/<executable>), from a copy whose sandbox helper
#     (chrome-sandbox) is made setuid root as the .deb's install does, when `sudo -n` works;
#     otherwise with --no-sandbox, and it says so;
#   - every .AppImage, unpacked with its own --appimage-extract (GitHub's runners have no FUSE
#     to mount it) and started through its AppRun, with --no-sandbox: an AppImage can't carry a
#     setuid helper, and Ubuntu 24.04 does not let an unprivileged app make its own sandbox.
#
# Each start uses a new, empty home in a temporary folder, a random port, the Fake provider,
# no window (--hidden), no update check, no GitHub sync and no built-in providers, under a
# virtual display (Xvfb) when there is no $DISPLAY. The check requires, within the limit:
# the home's install token and runner lock, an answer from the server's /api/health (which
# needs no token) and from /api/settings with that token, and a live runner process. Then it sends SIGTERM and requires the app to exit within
# the limit; a watchdog ends it instead of waiting forever. The .deb is not started (it needs
# a system-wide install).
#
# A failure prints `::error::` lines and, in GitHub Actions, writes the app's output and the
# tails of its logs to the job summary; the script then exits 1.
#
#   bash apps/desktop/scripts/check-linux-launch.sh [release-dir]
#
# LAUNCH_LIMIT (seconds, default 90) is the time a start, and again a quit, may take.
set -euo pipefail

release="${1:-apps/desktop/release}"
limit="${LAUNCH_LIMIT:-90}"
work="$(mktemp -d "${TMPDIR:-/tmp}/codeden-linux-check.XXXXXX")"
pids=""
xvfb_pid=""

cleanup() {
  for pid in $pids; do kill -KILL "$pid" 2> /dev/null || true; done
  if [ -n "$xvfb_pid" ]; then kill "$xvfb_pid" 2> /dev/null || true; fi
  rm -rf "$work" 2> /dev/null || true
}
trap cleanup EXIT

failures=0
started=()
fail() {
  echo "::error::$*"
  failures=$((failures + 1))
}

# A line for the job summary (GitHub Actions only).
summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then printf '%s\n' "$@" >> "$GITHUB_STEP_SUMMARY"; fi
}

# The app's output and its own logs: printed, and in the job summary.
report_logs() {
  local label="$1" home="$2" out="$3" file
  summary "" "<details open><summary>${label}: the app's output and logs</summary>" ""
  for file in "$out" "$home"/logs/*.log; do
    [ -f "$file" ] || continue
    echo "--- $file"
    tail -n 50 "$file" || true
    summary "\`${file#"$work"/}\` (last 50 lines):" "" '````' "$(tail -n 50 "$file" 2> /dev/null)" '````' ""
  done
  summary "</details>" ""
}

# A virtual display when there is none (a CI runner, an SSH session).
ensure_display() {
  if [ -n "${DISPLAY:-}" ]; then return; fi
  if ! command -v Xvfb > /dev/null; then
    fail "there is no display and no Xvfb to make one (install the xvfb package)"
    return 1
  fi
  local n
  for n in $(seq 90 199); do
    [ -e "/tmp/.X11-unix/X$n" ] || [ -e "/tmp/.X$n-lock" ] || break
  done
  Xvfb ":$n" -screen 0 1280x800x24 -nolisten tcp > "$work/xvfb.log" 2>&1 &
  xvfb_pid=$!
  for _ in $(seq 1 20); do
    [ -e "/tmp/.X11-unix/X$n" ] && break
    sleep 0.5
  done
  if [ ! -e "/tmp/.X11-unix/X$n" ]; then
    fail "Xvfb did not start on display :$n"
    cat "$work/xvfb.log" || true
    return 1
  fi
  export DISPLAY=":$n"
  echo "Started a virtual display on :$n"
}

# The app's own executable in an unpacked folder: the top-level program that is not one of
# Chromium's helpers or a library.
executable_in() {
  local dir="$1" file
  for file in "$dir"/*; do
    [ -f "$file" ] && [ -x "$file" ] || continue
    case "$(basename "$file")" in
      chrome-sandbox | chrome_crashpad_handler | *.so | *.so.*) continue ;;
    esac
    echo "$file"
    return 0
  done
  return 1
}

# The runner's pid from a home's runner lock (empty when there is none yet).
runner_of() {
  [ -f "$1/runner/runner.json" ] || return 0
  node -p "require(process.argv[1]).pid" "$1/runner/runner.json" 2> /dev/null || true
}

# Adds a home's runner to the processes this check ends, as soon as its lock appears, whether
# or not the server ever answers: the runner outlives the app by design.
track_runner() {
  local pid
  pid="$(runner_of "$1")"
  case " $pids " in *" $pid "*) return 0 ;; esac
  if [ -n "$pid" ]; then pids="$pids $pid"; fi
}

# Starts one build, requires its server and runner, then requires it to quit on SIGTERM.
#   launch <label> <program> [extra args...]
launch() {
  local label="$1" program="$2"
  shift 2
  local home="$work/home-$label" out="$work/app-$label.log"
  local port=$((47000 + RANDOM % 2000))
  mkdir -p "$home"
  echo "--- start: $label (home $home, port $port)"
  CODEDEN_HOME="" CODEDEN_UPDATE_CHECK=0 CODEDEN_GITHUB_SYNC=0 CODEDEN_BUILTIN_PROVIDERS=0 \
    "$program" "$@" --home "$home" --port "$port" --fake --hidden > "$out" 2>&1 &
  local app_pid=$!
  pids="$pids $app_pid"

  # The limit is elapsed time: each request gets only what is left of it, and an answer after
  # the deadline does not count.
  local healthy=false runner_pid="" token left deadline=$((SECONDS + limit))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if ! kill -0 "$app_pid" 2> /dev/null; then break; fi
    track_runner "$home"
    if [ -f "$home/install-token" ] && [ -f "$home/runner/runner.json" ]; then
      token="$(cat "$home/install-token")"
      left=$((deadline - SECONDS))
      [ "$left" -gt 5 ] && left=5
      # /api/health answers without a token; /api/settings only with the install token.
      if [ "$left" -gt 0 ] &&
        curl -sf --max-time "$left" "http://127.0.0.1:$port/api/health" > /dev/null &&
        curl -sf --max-time "$left" -H "authorization: Bearer $token" \
          "http://127.0.0.1:$port/api/settings" > /dev/null &&
        [ "$SECONDS" -le "$deadline" ]; then
        runner_pid="$(runner_of "$home")"
        healthy=true
        break
      fi
    fi
    sleep 1
  done
  track_runner "$home"

  local ok=true
  if ! kill -0 "$app_pid" 2> /dev/null; then
    fail "$label: the app exited before its server and runner answered"
    ok=false
  elif [ "$healthy" != true ]; then
    fail "$label: the app's server did not answer /api/health and, with the install token, /api/settings within $limit s"
    ok=false
  elif [ -z "$runner_pid" ] || ! kill -0 "$runner_pid" 2> /dev/null; then
    fail "$label: the server answered, but no runner is alive"
    ok=false
  else
    echo "$label: the app started its server on port $port and the runner (pid $runner_pid)"
  fi

  # The app must quit on SIGTERM; one that hangs would hang for users too. Never wait forever.
  # The marker tells this check's kill apart from the app's own quit watchdog (both SIGKILL).
  local killed="$work/killed-by-check-$label" status=0
  kill -TERM "$app_pid" 2> /dev/null || true
  (sleep "$limit" && touch "$killed" && kill -KILL "$app_pid") > /dev/null 2>&1 &
  local watchdog=$!
  wait "$app_pid" 2> /dev/null || status=$?
  kill "$watchdog" 2> /dev/null || true
  # The runner outlives the app by design (it keeps sessions going); this check ends it, also
  # one that wrote its lock late or when the server never answered.
  track_runner "$home"
  local runner
  for runner in $(runner_of "$home") $runner_pid; do kill "$runner" 2> /dev/null || true; done

  if [ -f "$killed" ]; then
    fail "$label: the app did not quit within $limit s of SIGTERM"
    ok=false
  elif [ "$ok" = true ] && [ "$status" -eq 137 ]; then
    # It quit in time, but only because its watchdog ended a main thread stuck in shutdown.
    echo "::warning::$label: the app's quit watchdog had to end it (its main thread hung while quitting)"
    report_logs "$label" "$home" "$out"
  elif [ "$ok" = true ]; then
    echo "$label: quit on SIGTERM (exit status $status)"
  fi
  if [ "$ok" = true ]; then
    started+=("$label")
  else
    report_logs "$label" "$home" "$out"
  fi
}

summary "### Linux: start-and-quit check" ""
ensure_display || {
  summary "No display could be made, so nothing was started." ""
  exit 1
}

# --- The unpacked app ------------------------------------------------------------------------
unpacked="$release/linux-unpacked"
if [ ! -d "$unpacked" ]; then
  fail "no linux-unpacked folder in $release"
else
  copy="$work/linux-unpacked"
  cp -a "$unpacked" "$copy"
  sandbox_note="with Chromium's sandbox (chrome-sandbox setuid root, as the .deb installs it)"
  extra=()
  if [ -f "$copy/chrome-sandbox" ] && sudo -n true 2> /dev/null &&
    sudo -n chown root:root "$copy/chrome-sandbox" && sudo -n chmod 4755 "$copy/chrome-sandbox"; then
    :
  else
    sandbox_note="with --no-sandbox (no sudo here to make chrome-sandbox setuid root)"
    extra=(--no-sandbox)
  fi
  if program="$(executable_in "$copy")"; then
    echo "=== linux-unpacked/$(basename "$program"), $sandbox_note"
    before=${#started[@]}
    launch "linux-unpacked" "$program" ${extra[@]+"${extra[@]}"}
    if [ ${#started[@]} -gt "$before" ]; then
      summary "- \`linux-unpacked/$(basename "$program")\` started, answered and quit, $sandbox_note."
    fi
  else
    fail "no executable in $unpacked"
  fi
fi

# --- Every AppImage ---------------------------------------------------------------------------
appimages=0
for image in "$release"/*.AppImage; do
  [ -f "$image" ] || continue
  appimages=$((appimages + 1))
  label="$(basename "$image")"
  echo "=== $label"
  dest="$work/appimage-$appimages"
  mkdir -p "$dest"
  cp "$image" "$dest/app.AppImage"
  chmod +x "$dest/app.AppImage"
  if ! (cd "$dest" && ./app.AppImage --appimage-extract > /dev/null); then
    fail "$label: --appimage-extract failed (the file is not a working AppImage)"
    continue
  fi
  if [ ! -x "$dest/squashfs-root/AppRun" ]; then
    fail "$label: the AppImage has no AppRun"
    continue
  fi
  before=${#started[@]}
  APPIMAGE="$dest/app.AppImage" APPDIR="$dest/squashfs-root" \
    launch "$label" "$dest/squashfs-root/AppRun" --no-sandbox
  if [ ${#started[@]} -gt "$before" ]; then
    summary "- \`$label\` (extracted, started through its AppRun with --no-sandbox) started, answered and quit."
  fi
done
[ "$appimages" -gt 0 ] || fail "no .AppImage in $release"
summary "- The \`.deb\` is not started: it needs a system-wide install." ""

if [ "$failures" -gt 0 ]; then
  echo "::error::$failures Linux start-and-quit check(s) failed"
  summary "**$failures check(s) failed.** See the output and logs above." ""
  exit 1
fi
echo "All Linux start-and-quit checks passed: ${started[*]}"
