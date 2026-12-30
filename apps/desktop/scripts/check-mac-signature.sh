#!/usr/bin/env bash
# Checks the macOS desktop builds the way a user gets them (macOS only; the "Release
# CodeHarden" workflow, harden-release.yml, runs it after packaging). For every .dmg (what
# people install) and .zip (what the updater downloads) in the release folder, it takes the
# app out and:
#
#   1. verifies the code signature (codesign --verify --deep --strict), that it uses the
#      hardened runtime with our entitlements, and that every executable and native module
#      inside carries a valid signature (Apple silicon kills unsigned code);
#   2. launches it from the .dmg: the main binary as Node.js (how the server and runner run),
#      loading node-pty (and spawning a PTY through its helper) and the keychain module, then
#      the app itself with the Fake provider until its server and runner answer;
#   3. marks it as downloaded (the quarantine attribute a browser adds) and asks Gatekeeper
#      about it (spctl --assess). An app without a Developer ID is rejected (not notarized),
#      which the user can allow once; the job fails if the signature is missing or broken,
#      which macOS reports as "damaged" with no way to open the app.
#
# The launch runs before the quarantine is added: macOS would ask a person to allow a
# downloaded app first (Privacy & Security > Open Anyway), which a CI job can't answer.
#
# REQUIRE_DEVELOPER_ID=1 (set when a Developer ID is configured) makes it stricter: the app
# must be signed with a Developer ID, carry a stapled notarization ticket, and be accepted by
# Gatekeeper as downloaded. An ad-hoc or un-notarized app then fails.
#
#   bash apps/desktop/scripts/check-mac-signature.sh [release-dir]
#
# ROSETTA_LAUNCH says whether the Intel (x64) app is started on an Apple silicon Mac, through
# Rosetta. macOS tells the person at the computer that such an app won't open in macOS 28, so
# it is off by default and on in GitHub Actions only. ROSETTA_LAUNCH=1 turns it on here,
# ROSETTA_LAUNCH=0 turns it off in Actions (when an Intel runner checks the same files, where
# the Intel app starts natively and this setting changes nothing). Every other check of the
# Intel app, its signature and Gatekeeper's verdict, always runs.
#
# Written for the bash 3.2 that ships with macOS.
set -euo pipefail

release="${1:-apps/desktop/release}"
require_id="${REQUIRE_DEVELOPER_ID:-}"
work="$(mktemp -d "${TMPDIR:-/tmp}/codeden-mac-check.XXXXXX")"
pids=""
rosetta_launch="${ROSETTA_LAUNCH:-}"
if [ -z "$rosetta_launch" ]; then
  if [ "${GITHUB_ACTIONS:-}" = true ]; then rosetta_launch=1; else rosetta_launch=0; fi
fi

# The machine's own architecture. `uname -m` says x86_64 to a shell that itself runs in Rosetta.
host_arch() {
  if [ "$(sysctl -n hw.optional.arm64 2> /dev/null || true)" = 1 ]; then echo arm64; else uname -m; fi
}
host="$(host_arch)"

cleanup() {
  for pid in $pids; do kill "$pid" 2> /dev/null || true; done
  # The app's server and runner outlive it by design, and a check that failed or was stopped
  # early never learned their ids. Whatever still runs from this check's own folder ends here.
  # By the folder's unique name, not its path: macOS's TMPDIR ends in a slash, so $work holds
  # "//", and a process started through its resolved path shows /private/... with one slash.
  pkill -KILL -f "${work##*/}/" 2> /dev/null || true
  for mnt in "$work"/mnt-*; do
    [ -d "$mnt" ] && hdiutil detach -quiet -force "$mnt" 2> /dev/null || true
  done
  rm -rf "$work"
}
trap cleanup EXIT

failures=0
fail() {
  echo "::error::$*"
  failures=$((failures + 1))
}

# Runs a command, killed after $1 seconds (macOS has no `timeout`).
with_timeout() {
  local secs="$1"
  shift
  perl -e 'alarm shift; exec @ARGV' "$secs" "$@"
}

# Rosetta can run the x64 build on Apple silicon, when ROSETTA_LAUNCH allows it. The setting is
# read first: even the probe is an Intel program.
can_run() {
  [ "$1" = "$host" ] && return 0
  [ "$1" = x86_64 ] && [ "$host" = arm64 ] && [ "$rosetta_launch" = 1 ] &&
    arch -x86_64 /usr/bin/true 2> /dev/null
}

# --- 1. The signature -----------------------------------------------------------------------
check_signature() {
  local app="$1" label="$2"
  echo "--- codesign --verify ($label)"
  if ! codesign --verify --deep --strict --verbose=2 "$app" 2>&1; then
    fail "$label: the code signature is missing or invalid (macOS would call the app damaged)"
    return
  fi

  local info
  info="$(codesign -dv --verbose=4 "$app" 2>&1 || true)"
  echo "$info" | grep -E '^(Identifier|Format|CodeDirectory|Signature|Authority|TeamIdentifier|Runtime Version)' || true
  if echo "$info" | grep -q 'Authority=Developer ID Application'; then
    echo "$label: signed with a Developer ID"
    if [ "$require_id" = 1 ]; then
      xcrun stapler validate "$app" ||
        fail "$label: no notarization ticket is stapled to the app"
    fi
  elif [ "$require_id" = 1 ]; then
    fail "$label: signing is configured, but the app is not signed with a Developer ID"
  elif echo "$info" | grep -q 'Signature=adhoc'; then
    echo "$label: signed ad hoc (no Developer ID configured)"
  else
    fail "$label: neither a Developer ID nor an ad-hoc signature"
  fi
  echo "$info" | grep -qE 'flags=0x[0-9a-f]+\([^)]*runtime' ||
    fail "$label: the hardened runtime is not enabled"

  local entitlements
  entitlements="$(codesign -d --entitlements - "$app" 2>&1 || true)"
  for key in com.apple.security.cs.allow-jit \
    com.apple.security.cs.allow-unsigned-executable-memory \
    com.apple.security.cs.disable-library-validation \
    com.apple.security.device.audio-input; do
    echo "$entitlements" | grep -q "$key" || fail "$label: entitlement $key is missing"
  done

  # Every Mach-O file (helpers, frameworks' binaries, native modules, node-pty's spawn-helper).
  local count=0 bad=0 file
  while IFS= read -r -d '' file; do
    case "$(file -b "$file")" in
      *Mach-O*)
        count=$((count + 1))
        if ! codesign --verify --strict "$file" 2> /dev/null; then
          echo "not validly signed: ${file#"$app"/}"
          bad=$((bad + 1))
        fi
        ;;
    esac
  done < <(find "$app" -type f \( -perm -u+x -o -name '*.node' -o -name '*.dylib' -o -name '*.so' -o -name spawn-helper \) -print0)
  echo "$label: $count Mach-O files, $bad without a valid signature"
  [ "$count" -gt 0 ] || fail "$label: found no Mach-O files"
  [ "$bad" -eq 0 ] || fail "$label: $bad Mach-O files have no valid signature"

  # node-pty starts every terminal through spawn-helper; without its executable bit they fail.
  local helpers=0
  while IFS= read -r -d '' file; do
    helpers=$((helpers + 1))
    [ -x "$file" ] || fail "$label: ${file#"$app"/} is not executable"
  done < <(find "$app/Contents/Resources/app/node_modules/node-pty" -type f -name spawn-helper -print0)
  [ "$helpers" -gt 0 ] || fail "$label: node-pty's spawn-helper is missing"
}

# The one .app in a folder (its name is the product's, which a fork sets).
app_in() {
  local found
  for found in "$1"/*.app; do
    if [ -d "$found" ]; then
      echo "$found"
      return 0
    fi
  done
  fail "no .app in $1"
  return 1
}

# --- 2. Launch ------------------------------------------------------------------------------
check_launch() {
  local app="$1" label="$2"
  local bin
  bin="$app/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")"
  local modules="$app/Contents/Resources/app/node_modules"
  local archs
  archs="$(lipo -archs "$bin")"
  if ! can_run "$archs"; then
    not_launched="$not_launched $label"
    if [ "$archs" = x86_64 ] && [ "$host" = arm64 ] && [ "$rosetta_launch" != 1 ]; then
      echo "$label: not started: it is the Intel app and this is an Apple silicon Mac (ROSETTA_LAUNCH=1 starts it through Rosetta)"
    else
      echo "::warning::$label: skipping the launch check, this $host Mac can't run $archs"
    fi
    return
  fi
  # Under Rosetta the first start translates Electron's framework, which takes minutes.
  local limit=90
  [ "$archs" = "$host" ] || limit=300

  echo "--- launch: the main binary as Node.js ($label)"
  local script='
    const dir = process.env.MODULES;
    require(dir + "/@napi-rs/keyring");
    const pty = require(dir + "/node-pty");
    const p = pty.spawn("/bin/echo", ["pty-ok"], {});
    let out = "";
    p.onData((d) => { out += d; });
    p.onExit(({ exitCode }) => {
      console.log("electron " + process.versions.electron + " (" + process.arch + "), pty: " + out.trim());
      process.exit(exitCode === 0 && out.includes("pty-ok") ? 0 : 1);
    });'
  if ! with_timeout "$limit" env ELECTRON_RUN_AS_NODE=1 MODULES="$modules" "$bin" -e "$script"; then
    fail "$label: the main binary did not run as Node.js with its native modules"
    return
  fi

  echo "--- launch: the app with its own server and runner ($label)"
  local home="$work/home-$label" port=$((47000 + RANDOM % 2000))
  mkdir -p "$home"
  CODEDEN_HOME="" CODEDEN_UPDATE_CHECK=0 CODEDEN_GITHUB_SYNC=0 CODEDEN_BUILTIN_PROVIDERS=0 \
    "$bin" --home "$home" --port "$port" --fake --hidden > "$work/app-$label.log" 2>&1 &
  local app_pid=$!
  pids="$pids $app_pid"

  local healthy=false runner_pid="" token
  for _ in $(seq 1 "$limit"); do
    if ! kill -0 "$app_pid" 2> /dev/null; then break; fi
    if [ -f "$home/install-token" ] && [ -f "$home/runner/runner.json" ]; then
      token="$(cat "$home/install-token")"
      if curl -sf --max-time 5 -H "authorization: Bearer $token" "http://127.0.0.1:$port/api/health" > /dev/null; then
        runner_pid="$(node -p "require(process.argv[1]).pid" "$home/runner/runner.json" 2> /dev/null || true)"
        healthy=true
        break
      fi
    fi
    sleep 1
  done

  if [ "$healthy" = true ] && [ -n "$runner_pid" ] && kill -0 "$runner_pid" 2> /dev/null; then
    echo "$label: the app started its server on port $port and the runner (pid $runner_pid)"
  else
    fail "$label: the app did not start its server and runner within $limit s"
    echo "--- app output"
    cat "$work/app-$label.log" || true
    for log in "$home"/logs/*.log; do
      if [ -f "$log" ]; then
        echo "--- $log"
        tail -n 50 "$log"
      fi
    done
  fi
  kill "$app_pid" 2> /dev/null || true
  if [ -n "$runner_pid" ]; then kill "$runner_pid" 2> /dev/null || true; fi
  # The app must quit on SIGTERM; one that hangs would hang for users too. Never wait forever.
  # It gets the same time as its launch: under Rosetta everything, shutdown included, is slow.
  # The marker tells this check's kill apart from the app's own quit watchdog (both SIGKILL).
  local killed="$work/killed-by-check-$label"
  (sleep "$limit" && touch "$killed" && kill -KILL "$app_pid") > /dev/null 2>&1 &
  local watchdog=$! status=0
  wait "$app_pid" 2> /dev/null || status=$?
  kill "$watchdog" 2> /dev/null || true
  if [ -f "$killed" ] && [ "$archs" = "$host" ]; then
    fail "$label: the app did not quit within $limit s of SIGTERM"
    print_app_logs "$label" "$home"
  elif [ -f "$killed" ]; then
    # Under Rosetta shutdown timing says little about a real Intel Mac:
    # report it, but only the native build's quit decides the release.
    echo "::warning::$label: the app did not quit within $limit s of SIGTERM under Rosetta"
    print_app_logs "$label" "$home"
  elif [ "$status" -eq 137 ]; then
    # It quit in time, but only because its watchdog ended a main thread stuck in shutdown.
    echo "::warning::$label: the app's quit watchdog had to end it (its main thread hung while quitting)"
    print_app_logs "$label" "$home"
  fi
}

# The app's output and its own logs, which show which quit step it was stuck in.
print_app_logs() {
  local label="$1" home="$2"
  echo "--- app output"
  tail -n 50 "$work/app-$label.log" || true
  for log in "$home"/logs/*.log; do
    if [ -f "$log" ]; then
      echo "--- $log"
      tail -n 40 "$log"
    fi
  done
}

# --- 3. Downloaded: Gatekeeper ---------------------------------------------------------------
check_gatekeeper() {
  local app="$1" label="$2"
  echo "--- quarantine + spctl --assess ($label)"
  xattr -r -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;" "$app"
  xattr -p com.apple.quarantine "$app"
  local out
  out="$(with_timeout 300 spctl --assess --type execute -vv "$app" 2>&1 || true)"
  echo "$out"
  if echo "$out" | grep -qiE 'not signed at all|invalid signature|sealed resource|has been modified|damaged|code has no resources|nested code is modified'; then
    fail "$label: Gatekeeper would report the downloaded app as damaged"
  elif echo "$out" | grep -q ': accepted'; then
    echo "$label: Gatekeeper accepts it (Developer ID, notarized)"
  elif [ "$require_id" = 1 ]; then
    fail "$label: signing is configured, but Gatekeeper does not accept the downloaded app (not notarized?)"
  elif echo "$out" | grep -q ': rejected'; then
    echo "$label: Gatekeeper rejects it as unnotarized, as expected without a Developer ID (the user allows it once under Privacy & Security > Open Anyway)"
  else
    fail "$label: unexpected spctl result"
  fi
  # The signature must still hold with the quarantine attribute on every file.
  codesign --verify --deep --strict "$app" ||
    fail "$label: the signature does not verify once the app is quarantined"
}

dmg_count=0
zip_count=0
not_launched=""
for dmg in "$release"/*.dmg; do
  [ -f "$dmg" ] || continue
  dmg_count=$((dmg_count + 1))
  label="$(basename "$dmg")"
  echo "=== $label"
  mnt="$work/mnt-$label"
  mkdir -p "$mnt"
  with_timeout 300 hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$mnt" "$dmg" > /dev/null
  dest="$work/dmg-$label"
  mkdir -p "$dest"
  src="$(app_in "$mnt")" || { hdiutil detach -quiet "$mnt"; continue; }
  app="$dest/$(basename "$src")"
  ditto "$src" "$app"
  hdiutil detach -quiet "$mnt"
  check_signature "$app" "$label"
  check_launch "$app" "$label"
  check_gatekeeper "$app" "$label"
done

for zip in "$release"/*.zip; do
  [ -f "$zip" ] || continue
  zip_count=$((zip_count + 1))
  label="$(basename "$zip")"
  echo "=== $label"
  dest="$work/zip-$label"
  mkdir -p "$dest"
  ditto -x -k "$zip" "$dest"
  app="$(app_in "$dest")" || continue
  check_signature "$app" "$label"
  check_gatekeeper "$app" "$label"
done

if [ "$dmg_count" -eq 0 ] || [ "$zip_count" -eq 0 ]; then
  fail "expected at least one .dmg and one .zip in $release (found $dmg_count and $zip_count)"
fi
if [ "$failures" -gt 0 ]; then
  echo "::error::$failures macOS signing check(s) failed"
  exit 1
fi
echo "All macOS signing checks passed ($dmg_count dmg, $zip_count zip)."
[ -z "$not_launched" ] || echo "Not started here:$not_launched"
