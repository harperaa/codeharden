# Starts the Windows desktop builds the way a person does, and requires each to come up and to
# quit (Windows only; .github/workflows/harden-desktop.yml runs it after packaging, before the
# installers are uploaded). It starts:
#
#   - the unpacked app (release\win-unpacked\<Product>.exe);
#   - with -Install (the workflow passes it; GitHub's runners are thrown away after the job),
#     the installer (release\*Setup*.exe), run silently into a new temporary folder
#     (/S /D=<folder>), then the app it installed, which is uninstalled silently afterwards.
#     Without -Install only the unpacked app is started, and the summary says so: on a
#     person's own computer the installer would replace their installed app.
#
# Each start uses a new, empty home in a temporary folder, a random port, the Fake provider,
# no window (--hidden), no update check, no GitHub sync and no built-in providers. The check
# requires, within the limit: the home's install token and runner lock, an answer from the
# server's /api/health (which needs no token) and from /api/settings with that token, and a
# live runner process.
#
# Then it stops the app. Windows has no SIGTERM: it first sends the close request `taskkill`
# sends without /F (what Windows asks a program that should close). The app's window closes
# into the tray by design (Quit is explicit, from the tray menu), so the app may keep running;
# then the check ends its process tree (taskkill /T /F) and requires every process of the app
# to be gone within the limit. The summary says which of the two ended it.
#
# A failure prints `::error::` lines and, in GitHub Actions, writes the app's output and the
# tails of its logs to the job summary; the script then exits 1.
#
#   pwsh -NoProfile -File apps/desktop/scripts/check-windows-launch.ps1 [release-dir] [-Install]
#
# LAUNCH_LIMIT (seconds, default 120) is the time a start, and again a stop, may take.
param(
  [string]$Release = "apps/desktop/release",
  [switch]$Install
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3

$limit = if ($env:LAUNCH_LIMIT) { [int]$env:LAUNCH_LIMIT } else { 120 }
$Release = (Resolve-Path $Release).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ("codeden-win-check-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null
$script:failures = 0
$script:started = @()

function Fail([string]$message) {
  Write-Host "::error::$message"
  $script:failures++
}

# A line for the job summary (GitHub Actions only).
function Summary([string[]]$lines) {
  if ($env:GITHUB_STEP_SUMMARY) { Add-Content -Path $env:GITHUB_STEP_SUMMARY -Value $lines -Encoding utf8 }
}

# The app's output and its own logs: printed, and in the job summary.
function Report-Logs([string]$label, [string]$appHome, [string[]]$outputs) {
  Summary @("", "<details open><summary>${label}: the app's output and logs</summary>", "")
  $files = @($outputs) + @(Get-ChildItem -Path (Join-Path $appHome "logs") -Filter *.log -ErrorAction SilentlyContinue | ForEach-Object FullName)
  foreach ($file in $files) {
    if (-not (Test-Path $file)) { continue }
    $tail = @(Get-Content -Path $file -Tail 50 -ErrorAction SilentlyContinue)
    Write-Host "--- $file"
    $tail | ForEach-Object { Write-Host $_ }
    Summary (@("``$($file.Substring($work.Length + 1))`` (last 50 lines):", "", '````') + $tail + @('````', ""))
  }
  Summary @("</details>", "")
}

# Every running process whose program lies in a folder.
function Processes-In([string]$dir) {
  $prefix = $dir.TrimEnd("\") + "\"
  @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
      try { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } catch { $false }
    })
}

# The app's own program in a folder (not its uninstaller).
function Executable-In([string]$dir) {
  Get-ChildItem -Path $dir -Filter *.exe -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notlike "Uninstall *" } |
    Select-Object -First 1
}

# The runner's pid from a home's runner lock, or $null when there is none (yet) or it can't be
# read.
function Runner-Of([string]$appHome) {
  $lock = Join-Path $appHome "runner\runner.json"
  if (-not (Test-Path $lock)) { return $null }
  try {
    $value = Get-Content -Raw $lock | ConvertFrom-Json
    if ($value.PSObject.Properties.Name -contains "pid") { return [int]$value.pid }
  } catch { }
  return $null
}

function Quote([string]$arg) { if ($arg -match '\s') { '"' + $arg + '"' } else { $arg } }

# Starts one build, requires its server and runner, then requires it to stop.
function Test-Launch([string]$label, [string]$exe) {
  $appDir = Split-Path -Parent $exe
  $appHome = Join-Path $work "home-$label"
  New-Item -ItemType Directory -Path $appHome | Out-Null
  $out = Join-Path $work "app-$label.out.log"
  $err = Join-Path $work "app-$label.err.log"
  $port = Get-Random -Minimum 47000 -Maximum 49000
  Write-Host "--- start: $label (home $appHome, port $port)"

  $saved = @{}
  $env_ = @{ CODEDEN_HOME = $null; CODEDEN_UPDATE_CHECK = "0"; CODEDEN_GITHUB_SYNC = "0"; CODEDEN_BUILTIN_PROVIDERS = "0" }
  foreach ($name in $env_.Keys) {
    $saved[$name] = [Environment]::GetEnvironmentVariable($name)
    [Environment]::SetEnvironmentVariable($name, $env_[$name])
  }
  try {
    $arguments = @("--home", (Quote $appHome), "--port", "$port", "--fake", "--hidden") -join " "
    $app = Start-Process -FilePath $exe -ArgumentList $arguments -PassThru `
      -RedirectStandardOutput $out -RedirectStandardError $err
  } finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
  }

  $healthy = $false
  $runner = $null
  $broke = $null
  $deadline = (Get-Date).AddSeconds($limit)
  # Whatever goes wrong while waiting (a file that can't be read), the app is still stopped and
  # its logs reported below: an error here is a failed check, not a skipped cleanup.
  try {
    while ((Get-Date) -lt $deadline -and -not $app.HasExited) {
      $tokenFile = Join-Path $appHome "install-token"
      if ((Test-Path $tokenFile) -and (Runner-Of $appHome)) {
        try {
          $token = (Get-Content -Raw $tokenFile).Trim()
          $left = [Math]::Min(5, [int][Math]::Floor(($deadline - (Get-Date)).TotalSeconds))
          if ($left -lt 1) { break }
          # /api/health answers without a token; /api/settings only with the install token.
          Invoke-WebRequest -UseBasicParsing -TimeoutSec $left -Uri "http://127.0.0.1:$port/api/health" | Out-Null
          Invoke-WebRequest -UseBasicParsing -TimeoutSec $left -Uri "http://127.0.0.1:$port/api/settings" `
            -Headers @{ authorization = "Bearer $token" } | Out-Null
          if ((Get-Date) -le $deadline) {
            $runner = Runner-Of $appHome
            $healthy = $true
          }
          break
        } catch { }
      }
      Start-Sleep -Seconds 1
    }
  } catch {
    $broke = $_.Exception.Message
  }

  $ok = $true
  if ($broke) {
    Fail "${label}: the check stopped while waiting for the app: $broke"
    $ok = $false
  } elseif ($app.HasExited) {
    Fail "${label}: the app exited (code $($app.ExitCode)) before its server and runner answered"
    $ok = $false
  } elseif (-not $healthy) {
    Fail "${label}: the app's server did not answer /api/health and, with the install token, /api/settings within $limit s"
    $ok = $false
  } elseif (-not $runner -or -not (Get-Process -Id $runner -ErrorAction SilentlyContinue)) {
    Fail "${label}: the server answered, but no runner is alive"
    $ok = $false
  } else {
    Write-Host "${label}: the app started its server on port $port and the runner (pid $runner)"
  }

  # Stop it: the close request first, then its process tree. Never wait forever.
  $how = "already exited"
  if (-not $app.HasExited) {
    & taskkill.exe /PID $app.Id 2>&1 | Out-Null
    if ($app.WaitForExit(15000)) {
      $how = "quit on the close request (taskkill without /F)"
    } else {
      & taskkill.exe /PID $app.Id /T /F 2>&1 | Out-Null
      $how = "kept running in the tray on the close request (as designed), then was ended with taskkill /T /F"
    }
  }
  # The runner outlives the app by design (it keeps sessions going); this check ends it, also
  # one that wrote its lock late or when the server never answered.
  foreach ($pid_ in @($runner, (Runner-Of $appHome)) | Where-Object { $_ } | Select-Object -Unique) {
    Stop-Process -Id $pid_ -Force -ErrorAction SilentlyContinue
  }
  $deadline = (Get-Date).AddSeconds($limit)
  while ((Get-Date) -lt $deadline -and @(Processes-In $appDir).Count -gt 0) { Start-Sleep -Seconds 1 }
  $left = @(Processes-In $appDir)
  if ($left.Count -gt 0) {
    Fail "${label}: $($left.Count) process(es) of the app were still running $limit s after it was stopped: $(($left | ForEach-Object { "$($_.Name) ($($_.Id))" }) -join ', ')"
    $left | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
    $ok = $false
  }

  if ($ok) {
    Write-Host "${label}: $how"
    $script:started += $label
    Summary "- ``$label`` started, answered, and $how."
  } else {
    Report-Logs $label $appHome @($out, $err)
  }
}

Summary @("### Windows: start-and-quit check", "")
try {
  # --- The unpacked app ----------------------------------------------------------------------
  $unpacked = Join-Path $Release "win-unpacked"
  $exe = Executable-In $unpacked
  if (-not $exe) {
    Fail "no program in $unpacked"
  } else {
    Write-Host "=== win-unpacked\$($exe.Name)"
    Test-Launch "win-unpacked" $exe.FullName
  }

  # --- The installer -------------------------------------------------------------------------
  $setup = Get-ChildItem -Path $Release -Filter "*Setup*.exe" -File | Select-Object -First 1
  if (-not $Install) {
    Summary "- The installer was not run (no -Install): only the unpacked app was started."
  } elseif (-not $setup) {
    Fail "no installer (*Setup*.exe) in $Release"
  } elseif (-not $exe) {
    Fail "the installer can't be checked: there is no unpacked app to name its program"
  } else {
    $target = Join-Path $work "installed"
    Write-Host "=== $($setup.Name): silent install into $target"
    # NSIS takes /D last and unquoted.
    $installer = Start-Process -FilePath $setup.FullName -ArgumentList "/S /D=$target" -PassThru
    if (-not $installer.WaitForExit($limit * 1000)) {
      Stop-Process -Id $installer.Id -Force -ErrorAction SilentlyContinue
      Fail "$($setup.Name): the silent install did not finish within $limit s"
    } elseif ($installer.ExitCode -ne 0) {
      Fail "$($setup.Name): the silent install failed (exit code $($installer.ExitCode))"
    } else {
      $installed = Join-Path $target $exe.Name
      if (-not (Test-Path $installed)) {
        Fail "$($setup.Name): the silent install left no $($exe.Name) in $target"
      } else {
        Test-Launch $setup.Name $installed
      }
      $uninstaller = Get-ChildItem -Path $target -Filter "Uninstall *.exe" -File -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($uninstaller) {
        $un = Start-Process -FilePath $uninstaller.FullName -ArgumentList "/S" -PassThru
        if (-not $un.WaitForExit($limit * 1000)) { Stop-Process -Id $un.Id -Force -ErrorAction SilentlyContinue }
      }
    }
  }
} catch {
  # The check's own error (not the app's) still fails the step, with where it happened.
  Fail "the check stopped on an error: $($_.Exception.Message) ($($_.InvocationInfo.PositionMessage -replace '\s+', ' '))"
} finally {
  Remove-Item -Recurse -Force -Path $work -ErrorAction SilentlyContinue
}

if ($script:failures -gt 0) {
  Write-Host "::error::$($script:failures) Windows start-and-quit check(s) failed"
  Summary @("", "**$($script:failures) check(s) failed.** See the output and logs above.", "")
  exit 1
}
Write-Host "All Windows start-and-quit checks passed: $($script:started -join ', ')"
