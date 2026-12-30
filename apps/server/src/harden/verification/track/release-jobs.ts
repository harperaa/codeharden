/**
 * The names GitHub reports for this repository's release work, in one place
 * (`docs/codeharden-verification-page.md`, "Which job is which step"). A job no row names is
 * still shown, under its own name, so a renamed or new job is never hidden: it only loses its
 * place among the steps until its name is added here.
 */

/** The nightly end-to-end workflow. */
export const NIGHTLY_WORKFLOW = "harden-e2e.yml";

/**
 * "Release CodeHarden": npm, the installers and the GitHub release in one run, for a repository
 * that has this workflow. Its jobs are asked for only of a release it made.
 */
export const RELEASE_WORKFLOW = "harden-release.yml";

/**
 * The workflows that publish a release: that one, and "Desktop installers", which builds the
 * installers and publishes the GitHub release of a tag whose npm package came from a terminal.
 */
export const RELEASE_WORKFLOWS = [RELEASE_WORKFLOW, "harden-desktop.yml"] as const;

/**
 * Every job of a real "Release CodeHarden" run, in order, by its exact name. All are required.
 * `publishes`: the step that says whether its result is out, which npm or GitHub answers.
 */
export const RELEASE_WORKFLOW_JOBS: ReadonlyArray<{ name: string; publishes?: string }> = [
  { name: "Check the release" },
  { name: "Wait for the tests of this code" },
  { name: "Unit tests (1/3)" },
  { name: "Unit tests (2/3)" },
  { name: "Unit tests (3/3)" },
  { name: "Pack the npm package" },
  { name: "Build (windows-latest)" },
  { name: "Build (macos-latest)" },
  { name: "Build (ubuntu-latest)" },
  { name: "Sign and notarize the macOS app" },
  { name: "Pack the macOS installers" },
  { name: "Check the lists of installers" },
  { name: "Publish on npm", publishes: "npm_publish" },
  { name: "Attach the installers and publish the release", publishes: "github_release" },
  { name: "Verify what was published" },
];

export interface ReleaseWorkflowStep {
  id: string;
  label: string;
  group: "pipeline" | "package" | "npm" | "installers";
  /** The job it is read from, and the step of that job; without one, the whole job. */
  job: string;
  inner?: string;
}

/** The steps those jobs show, in the order they happen; the two that publish are read elsewhere. */
export const RELEASE_WORKFLOW_STEPS: readonly ReleaseWorkflowStep[] = [
  { id: "release_check", label: "Release check", group: "pipeline", job: "Check the release" },
  {
    id: "release_tests",
    label: "Tests of the released code",
    group: "pipeline",
    job: "Wait for the tests of this code",
  },
  { id: "unit_tests_1", label: "Unit tests (1/3)", group: "pipeline", job: "Unit tests (1/3)" },
  { id: "unit_tests_2", label: "Unit tests (2/3)", group: "pipeline", job: "Unit tests (2/3)" },
  { id: "unit_tests_3", label: "Unit tests (3/3)", group: "pipeline", job: "Unit tests (3/3)" },
  { id: "tarball", label: "Tarball checks", group: "package", job: "Pack the npm package" },
  {
    id: "installers_macos_build",
    label: "macOS installers: build",
    group: "installers",
    job: "Build (macos-latest)",
    inner: "Build the macOS app",
  },
  {
    id: "installers_macos_signing",
    label: "macOS installers: signing",
    group: "installers",
    job: "Sign and notarize the macOS app",
  },
  {
    id: "installers_macos_pack",
    label: "macOS installers: pack",
    group: "installers",
    job: "Pack the macOS installers",
    inner: "Pack the installers",
  },
  {
    id: "installers_macos_launch",
    label: "macOS installers: signature and launch check",
    group: "installers",
    job: "Pack the macOS installers",
    inner: "Check the macOS signatures",
  },
  {
    id: "installers_windows_build",
    label: "Windows installers: build",
    group: "installers",
    job: "Build (windows-latest)",
    inner: "Build the installers",
  },
  {
    id: "installers_windows_launch",
    label: "Windows installers: launch check",
    group: "installers",
    job: "Build (windows-latest)",
    inner: "Check the Windows app starts and quits",
  },
  {
    id: "installers_linux_build",
    label: "Linux installers: build",
    group: "installers",
    job: "Build (ubuntu-latest)",
    inner: "Build the installers",
  },
  {
    id: "installers_linux_launch",
    label: "Linux installers: launch check",
    group: "installers",
    job: "Build (ubuntu-latest)",
    inner: "Check the Linux app starts and quits",
  },
  {
    id: "installers_lists",
    label: "Lists of installers",
    group: "installers",
    job: "Check the lists of installers",
  },
  {
    id: "npx_start",
    label: "Starts with npx",
    group: "npm",
    job: "Verify what was published",
    inner: "npx starts it",
  },
  {
    id: "published_check",
    label: "Check of what was published",
    group: "pipeline",
    job: "Verify what was published",
  },
];

/** Checks on the release's commit, by check name. `Analyze (…)` is CodeQL's own job per language. */
export const RELEASE_CHECKS = {
  ci: /^CI result$/,
  package: /^Build and install$/,
  codeql: /^(?:CodeQL|Analyze \(.+\))$/,
} as const;

/**
 * "Desktop installers", for the releases it made: its job that publishes. The installers have
 * their own table below; npm was published from a terminal.
 */
export const DESKTOP_PUBLISH_JOB = "Attach to the release and publish it";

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

/** The systems as "Desktop installers" built them, one job each. */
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
