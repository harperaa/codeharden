/** The folder beside the app's `dist/` that holds the runner bundle. */
export const RUNNER_BUNDLE_DIR: string;

/** What the server's lookup needs to find, relative to the bundle folder. */
export const RUNNER_BUNDLE_REQUIRED: string[];

/** The bundle's files in the CLI's `dist`: the top-level `.js` files and the notices. */
export function runnerBundleFiles(distDir: string): string[];

/** Copy the bundle from `cliDist` into `<appDir>/runner-bundle` with `manifest` beside it. */
export function stageRunnerBundle(
  cliDist: string,
  appDir: string,
  manifest: object,
): { files: number; bytes: number };

/** Stage this checkout's built bundle with the npm package's manifest into the app's stage. */
export function stageDesktopRunnerBundle(
  desktopRoot: string,
  stage: string,
  channel: { packageName: string; repository: string },
): void;

/** The staged runner bundle's files missing from the packed app folder. */
export function missingPackedRunnerBundle(stageDir: string, packedAppDir: string): string[];

/** Throws when files of the staged runner bundle did not reach the packed app. */
export function checkPackedRunnerBundle(stageDir: string, packedAppDir: string): void;
