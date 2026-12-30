/**
 * The names GitHub reports for this repository's release work, in one place
 * (`docs/codeharden-verification-page.md`, "Which job is which step"). A job no row names is
 * still shown, under its own name, so a renamed or new job is never hidden: it only loses its
 * place among the steps until its name is added here.
 */

/** The nightly end-to-end workflow. */
export const NIGHTLY_WORKFLOW = "harden-e2e.yml";

/** The workflows that publish a release: the one for npm and the installers, and the older one. */
export const RELEASE_WORKFLOWS = ["harden-release.yml", "harden-desktop.yml"] as const;

/** Checks on the release's commit, by check name. `Analyze (…)` is CodeQL's own job per language. */
export const RELEASE_CHECKS = {
  ci: /^CI result$/,
  package: /^Build and install$/,
  codeql: /^(?:CodeQL|Analyze \(.+\))$/,
} as const;

/** Release jobs that are one step each. The installers have their own table below. */
export const RELEASE_JOBS: ReadonlyArray<{ job: RegExp; step: string }> = [
  { job: /\bnpx\b/i, step: "npx_start" },
  { job: /\b(?:pack|tarball)\b/i, step: "tarball" },
  { job: /\bnpm\b/i, step: "npm_publish" },
  { job: /^Attach to the release and publish it$/i, step: "github_release" },
];

export interface InstallerSystem {
  id: "linux" | "macos" | "windows";
  label: string;
  /** Its build job. */
  job: RegExp;
  /** The step that starts the built app. */
  launch: RegExp;
  /** The step that checks its signature; null when the workflow has none, with why. */
  signing: RegExp | null;
  unsigned: string | null;
}

/** The job step that builds the installers. */
export const BUILD_STEP = /^Build the installers$/i;

export const INSTALLER_SYSTEMS: readonly InstallerSystem[] = [
  {
    id: "macos",
    label: "macOS",
    job: /\b(?:macos|mac)\b/i,
    // One script: the signature, and an app that launches.
    launch: /^Check the macOS signatures$/i,
    signing: /^Check the macOS signatures$/i,
    unsigned: null,
  },
  {
    id: "windows",
    label: "Windows",
    job: /\bwindows\b/i,
    launch: /^Check the Windows app starts/i,
    signing: null,
    unsigned: "The workflow doesn't check a Windows signature.",
  },
  {
    id: "linux",
    label: "Linux",
    job: /\b(?:ubuntu|linux)\b/i,
    launch: /^Check the Linux app starts/i,
    signing: null,
    unsigned: "Linux installers aren't signed.",
  },
];

/** The files a published release must hold: what "Check that every system's files are there" needs. */
export const RELEASE_FILES: ReadonlyArray<{ name: string; file: RegExp }> = [
  { name: "the Windows installer", file: /\.exe$/ },
  { name: "the Windows update file", file: /^latest\.yml$/ },
  { name: "the macOS disk image (Apple silicon)", file: /-arm64\.dmg$/ },
  { name: "the macOS disk image (Intel)", file: /-x64\.dmg$/ },
  { name: "the macOS update archive (Apple silicon)", file: /-arm64\.zip$/ },
  { name: "the macOS update archive (Intel)", file: /-x64\.zip$/ },
  { name: "the macOS update file", file: /^latest-mac\.yml$/ },
  { name: "the Linux AppImage", file: /\.AppImage$/ },
  { name: "the Debian package", file: /\.deb$/ },
  { name: "the Linux update file", file: /^latest-linux\.yml$/ },
];

/** The release tags (`v2026.1230.1149`). */
export const RELEASE_TAG = /^v\d{4}\.\d{4}\.\d{4}$/;
