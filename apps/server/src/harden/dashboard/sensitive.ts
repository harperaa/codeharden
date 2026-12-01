import { matchesGlob } from "../../services/factory/globs";
import {
  ALWAYS_PROTECTED_GLOB,
  isDocFile,
  isLicenseFile,
  isTestFile,
} from "../../services/factory/policy";
import { hasUnusualCharacters } from "../unusual-paths";

/**
 * Which areas a change touches, by path only (`docs/codeharden-dashboard.md`, "Sensitive
 * areas"). A path that looks sensitive but isn't only lowers confidence and raises risk, so the
 * patterns lean wide.
 */
export const SENSITIVE_AREAS: ReadonlyArray<{ id: string; label: string; globs: string[] }> = [
  {
    id: "security",
    label: "Security checks",
    // A name pattern matches a file's base name only (`*` never crosses `/`), so each one has
    // its folder form too: `src/security/check.ts` is as sensitive as `src/security.ts`.
    globs: [
      "**/policy/**",
      "**/*security*",
      "**/*security*/**",
      "**/redact*",
      "**/redact*/**",
      "**/*risk*.ts",
      "**/content-security*",
    ],
  },
  {
    id: "auth",
    label: "Auth, tokens, secrets",
    globs: [
      "**/auth/**",
      "**/auth.*",
      "**/auth-*",
      "**/auth_*",
      "**/*-auth*",
      "**/*_auth*",
      "**/oauth*",
      "**/oauth*/**",
      "**/*token*",
      "**/*token*/**",
      "**/*secret*",
      "**/*secret*/**",
      "**/*keychain*",
      "**/*keychain*/**",
      "**/*credential*",
      "**/*credential*/**",
      "**/*password*",
      "**/*password*/**",
    ],
  },
  {
    id: "ci_release",
    label: "CI and release",
    globs: [
      ".github/**",
      "scripts/release/**",
      "scripts/harden/**",
      "VERSION",
      "CODEHARDEN-CHANGELOG.md",
      "state/**",
      "**/electron-builder*",
      "**/Dockerfile",
    ],
  },
  { id: "migrations", label: "Migrations", globs: ["**/drizzle/**", "**/migrations/**"] },
  {
    id: "dependencies",
    label: "Dependencies",
    globs: [
      "**/package.json",
      "**/pnpm-lock.yaml",
      "**/package-lock.json",
      "**/yarn.lock",
      "**/*.lock",
      "**/requirements*.txt",
      "**/go.mod",
      "**/go.sum",
      "**/Cargo.toml",
      "**/pnpm-workspace.yaml",
      "**/.npmrc",
    ],
  },
  {
    id: "agent_config",
    label: "Agent instructions and config",
    // The project's own CodeDen folder (`.codeden/` in the repository), as the factory names it.
    globs: [ALWAYS_PROTECTED_GLOB, "**/CLAUDE.md", "**/AGENTS.md", ".claude/**", "**/.mcp.json"],
  },
];

/** Always protected for the dashboard, whatever the project says. */
export const ALWAYS_PROTECTED_GLOBS = [
  ALWAYS_PROTECTED_GLOB,
  ".github/workflows/**",
  "scripts/harden/**",
];

/** The labels of the sensitive areas these paths touch, in the table's order. */
export function sensitiveAreas(paths: readonly string[]): string[] {
  return SENSITIVE_AREAS.filter((area) =>
    paths.some((p) => area.globs.some((g) => matchesGlob(p, g))),
  ).map((area) => area.label);
}

/** Each sensitive area these paths touch, with every path in it, in the table's order. */
export function sensitiveAreaPaths(
  paths: readonly string[],
): Array<{ label: string; paths: string[] }> {
  return SENSITIVE_AREAS.flatMap((area) => {
    const hits = paths.filter((p) => area.globs.some((g) => matchesGlob(p, g)));
    return hits.length ? [{ label: area.label, paths: hits }] : [];
  });
}

/**
 * The paths that are protected: the project's `protectedPaths`, the always-protected globs,
 * license files, and any name with unusual characters.
 */
export function protectedPaths(
  paths: readonly string[],
  projectGlobs: readonly string[],
): string[] {
  const globs = [...ALWAYS_PROTECTED_GLOBS, ...projectGlobs];
  // A name with unusual characters can slip past a pattern (`**` stops at a line break): it
  // counts as protected (fail closed).
  return paths.filter(
    (p) => isLicenseFile(p) || hasUnusualCharacters(p) || globs.some((g) => matchesGlob(p, g)),
  );
}

/** Test files, source files and whether the change is documentation only. */
export function testShape(paths: readonly string[]): {
  tests: number;
  source: number;
  docsOnly: boolean;
} {
  const tests = paths.filter(isTestFile).length;
  const docs = paths.filter(isDocFile).length;
  return {
    tests,
    source: paths.length - tests - docs,
    docsOnly: paths.length > 0 && docs === paths.length,
  };
}
