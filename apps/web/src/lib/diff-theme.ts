/**
 * The diff and file viewers render in a shadow root with their theme's own background (black on
 * dark). This puts them on the app's surface; custom properties reach into the shadow root, so it
 * follows the theme. Pass it as the viewers' `unsafeCSS` option.
 */
export const DIFF_SURFACE_CSS =
  ":host, [data-diffs-header], [data-diff], [data-file], pre { --diffs-bg: var(--background) !important; }";
