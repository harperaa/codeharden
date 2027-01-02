// Keeps the fork's changes through upstream merges ("Keeping the fork's changes through
// upstream merges" in AGENTS.md). Two checks over the tracked source, read as text:
//
//   1. No product code uses one of upstream CodeDen's identity values as a value (its npm
//      package, repository, home folder, projects folder, port, app id, link scheme, keychain
//      service, app name, or its command in text that says what to type), except the uses in
//      ALLOWED below, each with its reason.
//   2. Every place the fork redirected to its own channel (CALL_SITES below) still reads it.
//      The same list holds the defaults the fork sets differently (`harden-defaults.ts`).
//   3. README.md keeps the fork's wording: the credit to upstream on top, and below it no
//      mention of upstream's name outside README_ALLOWED (upstream edits its README often, so
//      this file conflicts on syncs: a conflict is resolved to the fork's wording, and upstream's
//      content changes are carried over by hand).
//   4. Upstream changes the owner decided not to take (NOT_TAKEN below, and their CALL_SITES
//      rows) stay out: no product code has theirs, and their own files are not there.
//
// Upstream's values are fixed text here and are never compared with this fork's own names, so
// the test reads the same in CodeHarden and in a fork configured with its own variables.
//
// This file is under scripts/harden/, which the sync workflow never lets an upstream merge
// change without a review.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** What ships or builds the product. Tests, docs and the fork's own scripts are not scanned. */
const IN_SCOPE = [
  /^(?:apps|packages)\/[^/]+\/src\//,
  /^(?:apps|packages)\/[^/]+\/scripts\//,
  /^(?:apps|packages)\/[^/]+\/[^/]+\.(?:ts|mts|mjs|js|json|html)$/,
  /^apps\/web\/public\/[^/]+\.webmanifest$/,
  /^apps\/cli\/docker\//,
  /^apps\/desktop\/build\/[^/]+\.plist$/,
  /^apps\/server\/templates\//,
  /^package\.json$/,
];
const OUT_OF_SCOPE = [
  /(?:^|\/)(?:test|e2e|__tests__)\//,
  /\.(?:test|spec)\.[a-z]+$/,
  /(?:^|\/)(?:vitest|playwright)\.config\.[a-z]+$/,
  /(?:^|\/)tsconfig[^/]*\.json$/,
  /\.(?:png|jpe?g|gif|ico|icns|svg|woff2?|wasm)$/,
];

function inScope(file) {
  return IN_SCOPE.some((p) => p.test(file)) && !OUT_OF_SCOPE.some((p) => p.test(file));
}

/**
 * Upstream's identity values, as they appear when code uses them as a value. `back` says what
 * came back, `use` what the fork reads instead: a constant of
 * `packages/contracts/src/harden-channel.ts`, or in a build script a field of
 * `readHardenChannel()` (`scripts/harden/channel-define.mjs`).
 */
const RULES = [
  {
    id: "npm-package",
    pattern:
      /npmjs\.org\/codeden\b|\/package\/codeden\b|\bnpm (?:i|install|view|exec|update)\b[^"'`\n]*\bcodeden\b|\bnpx (?:-y |--yes )?codeden\b|\bcodeden@(?!localhost\b)|node_modules["',\s/\\]+codeden\b/,
    back: "upstream's npm package `codeden` (a registry URL, an install or npx command, or its folder in node_modules)",
    use: "HARDEN_PACKAGE_NAME, HARDEN_INSTALL_COMMAND, HARDEN_NPX_COMMAND or HARDEN_PACKAGE_SEGMENTS",
  },
  {
    id: "repository",
    pattern: /leonvanzyl/i,
    back: "upstream's GitHub repository `leonvanzyl/codeden`",
    use: "HARDEN_REPOSITORY or a URL helper (hardenRepositoryUrl, hardenReleaseUrl, hardenLatestReleaseUrl, hardenChangelogUrl, hardenDocsUrl); in a build script `readHardenChannel().repository`",
  },
  {
    id: "home-folder",
    pattern: /(?<![\w-])\.codeden(?![\w-])/,
    back: "upstream's home folder name `.codeden`",
    use: "HARDEN_HOME_DIRNAME (HARDEN_HOME_DISPLAY in text shown to people)",
  },
  {
    id: "projects-folder",
    pattern: /codeden-projects/,
    back: "upstream's projects folder name `codeden-projects`",
    use: "HARDEN_PROJECTS_DIRNAME",
  },
  {
    id: "default-port",
    pattern: /(?<![\w.])4317(?![\w.])/,
    back: "upstream's default port 4317",
    use: "HARDEN_DEFAULT_PORT (the CLI's and the desktop app's `DEFAULT_PORT` read it)",
  },
  {
    id: "app-id",
    pattern: /dev\.codeden\b/,
    back: "upstream's app id `dev.codeden.app`",
    use: "HARDEN_APP_ID; in the packaging config `readHardenChannel().appId`",
  },
  {
    id: "link-scheme",
    pattern: /\bcodeden:\/\/|["'`]codeden:["'`]/,
    back: "upstream's link scheme `codeden://`",
    use: "HARDEN_DEEP_LINK_SCHEME (contracts' `DEEP_LINK_SCHEME` reads it)",
  },
  {
    id: "bare-name",
    pattern: /(["'`])codeden\1/,
    back: "the bare text `codeden` as a value (upstream's package name, command, link scheme and keychain service are all this word)",
    use: "HARDEN_PACKAGE_NAME, HARDEN_COMMAND, HARDEN_DEEP_LINK_SCHEME, HARDEN_KEYCHAIN_SERVICE or HARDEN_APP_SLUG, whichever this value is",
  },
  {
    // The command followed by a subcommand, an option or an argument: `codeden password`,
    // `codeden --port`, `codeden <dir>`. Not part of a longer name: `.codeden/`, `codeden/…`
    // branches, `@codeden/…` packages, `mcp__codeden__…`, `CODEDEN_…` variables, `codeden-…`.
    id: "command-in-text",
    pattern: /(?<![\w./@$-])codeden (?:--?[a-z]|[a-z<[])/,
    back: "upstream's command `codeden` in text that says what to type or names the program (`Run: codeden password`, `codeden --port`)",
    use: "HARDEN_COMMAND, put into the text in place of the word (HARDEN_PACKAGE_NAME where the text means the npm package); a line of the CLI's help goes inside `HELP = named(...)` in `apps/cli/src/args.ts`",
  },
  {
    id: "app-name",
    pattern:
      /(["'`])CodeDen\1|\bCodeDen[-_](?:Setup|\$\{)|\bCodeDen\.(?:app|exe|AppImage)\b|(?:productName|shortcutName|executableName|artifactName|applicationName|setName|setAppUserModelId|setTitle|\btitle)\b\W{0,6}CodeDen\b/,
    back: "upstream's product name `CodeDen` where it names the app (its name, a title, an installer or executable name)",
    use: "HARDEN_PRODUCT_NAME; in the packaging config `readHardenChannel().productName`",
  },
  {
    id: "sandbox-names",
    pattern:
      /\bcodeden-runner:|\blabel=codeden\.|(["'`])codeden\.(?:install|session|project|runner|version|build)\1|`codeden-\$\{/,
    back: "upstream's name for something in Docker: the sandbox image `codeden-runner:<version>`, a `codeden.*` label, or a container or volume named `codeden-<id>`",
    use: "HARDEN_APP_SLUG, through `imageName`, `LABEL` (`apps/server/src/execution/docker/args.ts`) and `containerNameFor` (`docker/backend.ts`)",
  },
];

const ANY = /^/;
const MOCK = /^apps\/web\/src\/lib\/api\/(?:mock\/|network-api\.ts$)/;
const WHY = {
  project:
    "the `.codeden/` folder inside a project's repository (its settings, vision, notes and automations): a file format shared with upstream, not this install's home",
  sender:
    "the sender id of messages the app itself sends (contracts' `MessageSender`), kept in transcripts",
  resolver: "the id of the app as the one who closed an inbox item (a contracts enum value)",
  commenter: "the id of the app as the one who wrote a comment on work kept on this computer",
  mcp: "the `codeden` MCP server name agents see (their tools are `mcp__codeden__*`); renaming it would change every agent's tool names",
  mock: "sample data of the in-memory mock client (development only; builds always use the real server)",
  brand:
    "brand text the fork left as CodeDen: a label people read, not the app's identity on the machine",
  upstreamPack:
    "upstream's own manifest and publish step, kept as they are; the fork's release writes the name, links and README in a staging copy (`scripts/harden/npm-release.mjs`)",
  sandbox:
    "the package and command name inside the sandbox image (`codeden`, in `/opt/codeden`): nothing outside a container sees it, and the image is built on this machine from this build's own bundle, never fetched from npm under that name. What Docker itself is asked for by name (the image, labels, containers, volumes) is the fork's: rule `sandbox-names`",
  hello: "how the app introduces itself to an agent CLI or a web server (a client name)",
  commits: "the author name of checkpoint commits and of git inside the sandbox image",
  runnerLabel:
    "the prefix of the runner's own log and error lines: the process and its link, which the sandbox image starts as `codeden runner-link` (see `sandbox`). A label in a log, not a command a person is told to type",
};

/** A file upstream 0.18 adds: the entries for its work kept on this computer count from then on. */
const LOCAL_WORK = "packages/contracts/src/local-work.ts";

const BOX_OFF =
  "upstream's Upstash Box backend, which CodeHarden neither offers nor starts (`apps/server/src/harden/sandboxes/wrapper.ts`, pinned by `apps/server/test/harden-box-off.test.ts`): nothing reaches these names. If Box is ever offered, they must read the fork's identity first (the package it installs, its home, its Box names)";

/**
 * The uses of upstream's values that stay: `[files, text, reason]`. An entry exempts only the
 * text its pattern matches, in the files it names; anything else on the same line or in the
 * same file is still checked. Add an entry only with a reason a reviewer can judge ("the test
 * failed" is not one). An entry that no longer matches anything fails the test.
 *
 * `files` is one path, a pattern, or a list of them. A list is for a line upstream moves to
 * another file: the entry names the old and the new path, so it holds before and after that
 * sync merges (one match in any of them makes it used), and goes back to the one path once
 * the sync is in.
 */
// biome-ignore format: one entry per line, read as a table
const ALLOWED = [
  // --- the upstream home's name, kept on purpose
  ["packages/contracts/src/harden-channel.ts", /UPSTREAM_HOME_DIRNAME = "\.codeden"/, "the upstream home's name, kept to tell people about the old home (`hardenHomeNotice`); nothing is read from or written to it"],
  // --- `.codeden/` inside a repository
  [ANY, /(?<![~\w]\/)\.codeden\/(?:project\.json|VISION\.md|notes\.md)/, WHY.project],
  [/^apps\/(?:server\/src\/services\/factory\/prompts\.ts|web\/src\/lib\/api\/mock\/)/, /(?<![~\w]\/)\.codeden\/(?:automations\/|`)/, WHY.project],
  ["apps/server/src/services/automations/sources.ts", /join\("\.codeden", "automations"\)/, WHY.project],
  ["apps/server/src/services/projects/project-config.ts", /join\(projectPath, "\.codeden", "project\.json"\)/, WHY.project],
  ["apps/server/src/services/factory/policy.ts", /"\*\*\/\.codeden\/\*\*"|\(\?:\.\*\\\/\)\?\\\.codeden\\\//, WHY.project],
  ["packages/providers/src/policy/project-config.ts", /base === "\.codeden"|lastIndexOf\("\.codeden"\)|\/\\\.codeden\[\\\\\/\]\+/, WHY.project],
  ["apps/web/src/lib/api/mock/fixtures/workbench.ts", /d\("\.codeden",/, WHY.project],
  // --- ids in the protocol and in stored data
  [/^apps\/server\/src\/services\//, /\bfrom(?::| ===| !==) "codeden"/, WHY.sender],
  ["packages/providers/src/acp/session.ts", /from: "codeden"/, WHY.sender],
  ["apps/server/src/services/container.ts", /whenBusy: "queue" \}, "codeden"\)/, WHY.sender],
  ["apps/server/src/harden/ci-wake.ts", /from: "codeden"|whenBusy: "queue" \}, "codeden"\)/, WHY.sender],
  ["apps/server/src/services/sessions/session-service.ts", /\}, "codeden"\);/, WHY.sender],
  ["apps/server/src/services/orchestration/orchestration-service.ts", /^\s*"codeden",$/, WHY.sender],
  ["packages/contracts/src/input.ts", /^\s*"codeden",$/, WHY.sender],
  ["apps/server/src/events/reducer/signin.ts", /by: "codeden"/, WHY.resolver],
  ["apps/server/src/services/inbox-settle.ts", /const by = "codeden" as const/, WHY.resolver],
  ["apps/server/src/harden/inbox-settle.ts", /by: "codeden" as const/, WHY.resolver],
  ["packages/contracts/src/entities/inbox.ts", /z\.enum\(\["codeden", "factory", "pm"\]\)/, WHY.resolver],
  ["apps/server/src/services/automations/triage.ts", /by: "codeden"/, WHY.resolver],
  ["apps/server/src/services/github/triage-inbox.ts", /by: "codeden"/, WHY.resolver],
  [/^(?:apps\/server\/src\/routes\/api\.ts|packages\/contracts\/src\/ws\.ts)$/, /name: (?:"codeden"|z\.literal\("codeden"\)),/, "the protocol name in the health answer; a running server is found through its own home's lock file, so this name doesn't tell installs apart"],
  // --- the MCP server name
  ["apps/server/src/mcp/prompt.ts", /MCP_SERVER_NAME = "codeden"/, WHY.mcp],
  ["apps/server/src/mcp/endpoint.ts", /realm="codeden"|\{ name: "codeden", version: CODEDEN_VERSION \}/, WHY.mcp],
  ["apps/server/src/services/agent-config/agent-config-service.ts", /(?:provider|name): "codeden"/, WHY.mcp],
  ["packages/contracts/src/agent-config.ts", /z\.enum\(\["claude", "codex", "codeden"\]\)/, WHY.mcp],
  ["packages/providers/src/fake/session.ts", /server: "codeden"/, WHY.mcp],
  ["apps/web/src/lib/mcp-status.ts", /CODEDEN_MCP_SERVER = "codeden"|provider === "codeden"/, WHY.mcp],
  [/^apps\/web\/src\/components\/agents\/mcp-server(?:s|-dialog)\.tsx$/, /provider [!=]== "codeden"/, WHY.mcp],
  [/^apps\/web\/src\/lib\/api\/mock\/fixtures\/(?:config|sessions|transcripts-[ab])\.ts$/, /(?:provider|name): "codeden"|^\s*"codeden",$|mcp\("[\w-]+", "codeden",/, WHY.mcp],
  // --- the mock client's sample data
  ["apps/web/src/lib/api/mock/index.ts", /runTurn\(id, brief, "codeden"\)/, WHY.mock],
  [MOCK, /~\/\.codeden\/(?:wt|backups|orchestrator|models|deps)\b/, WHY.mock],
  [MOCK, /\\\\\.codeden\\\\wt\\\\/, WHY.mock],
  ["apps/web/src/lib/api/network-api.ts", /(?:url: "http:\/\/[\w.]+:|^\s*port: )4317\b/, WHY.mock],
  ["packages/contracts/src/dev-preview.ts", /DEV_PREVIEW_RESERVED_PORTS: readonly number\[\] = \[4317, 4417, 4318, 4319, 5173, 5174\];/, "upstream's default port in the list of ports a dev preview is never given: a port to keep away from, so that a preview can't take the port of an upstream install on the same machine. This install's own port is added to the list from HARDEN_DEFAULT_PORT (`dev-preview-service.ts`)"],
  // --- client names and commit authors
  [/^packages\/providers\/src\/(?:acp|codex)\/process\.ts$/, /clientInfo: \{ name: "codeden", title: "CodeDen",/, WHY.hello],
  ["apps/server/src/services/automations/import-link.ts", /"user-agent": "codeden"/, WHY.hello],
  ["apps/server/src/services/remote-image.ts", /"user-agent": "CodeDen"/, WHY.hello],
  ["packages/providers/src/opencode/session-open.ts", /INSTRUCTIONS_KEY = "codeden"/, "the key of the app's entry in an OpenCode session's instructions"],
  ["apps/runner/src/git/checkpoints.ts", /GIT_(?:AUTHOR|COMMITTER)_NAME: "CodeDen"/, WHY.commits],
  ["apps/cli/docker/Dockerfile", /user\.name "CodeDen"/, WHY.commits],
  ["apps/runner/src/git/checkpoints.ts", /"-m", "codeden checkpoint"/, "the reflog message of a checkpoint ref, written into repositories' git data: a stored label shared with upstream, not a command"],
  // --- the command name where it is not something a person is told to type
  ["apps/cli/src/args.ts", /^ {2}codeden (?=[a-z[])/, "a line of the CLI's help, inside `HELP = named(...)`: `named()` rewrites every such line to the channel's command before it is shown (the file's CALL_SITES entry checks that the help is still wrapped and that no such line stands outside it)"],
  ["apps/runner/src/main.ts", /(?<=["`])codeden runner: /, WHY.runnerLabel],
  ["apps/runner/src/link/runner-link.ts", /(?<=`)codeden runner-link: /, WHY.runnerLabel],
  ["packages/contracts/src/network.ts", /^\s*"codeden",$/, "an entry in the list of passwords too easy to guess"],
  // --- the sandbox image
  ["apps/server/src/execution/docker/args.ts", /^\s*"codeden",$/, WHY.sandbox],
  ["apps/server/src/execution/docker/image.ts", /\{ name: "codeden", version, private: true,/, WHY.sandbox],
  ["apps/server/src/harden/sandboxes/backend.ts", /^export const SANDBOX_CLI = "codeden";$/, `${WHY.sandbox}. A cloud sandbox's image is made the same way, from this build's bundle (docs/codeharden-cloud-sandboxes.md §5.4)`],
  // --- upstream's manifest and publish step
  ["apps/cli/package.json", /"name": "codeden"|"codeden": "\.\/dist\/cli\.js"|github\.com\/leonvanzyl\/codeden(?:\.git|\/issues)"/, WHY.upstreamPack],
  ["apps/cli/scripts/copy-readme.mjs", /(?:REPO|RAW) = "https:\/\/(?:github\.com|raw\.githubusercontent\.com)\/leonvanzyl\/codeden(?:\/main)?"/, WHY.upstreamPack],
  // --- brand text
  ["apps/web/src/components/shell/live-effects.tsx", /\?\? "CodeDen",/, WHY.brand],
  ["apps/web/src/components/thread/sender-message.tsx", /codeden: (?:\{ label: )?"CodeDen"/, WHY.brand],
  ["apps/web/src/components/agents/mcp-servers.tsx", /codeden: "CodeDen"/, WHY.brand],
  ["apps/web/src/components/automations/meta.ts", /database: "CodeDen"/, WHY.brand],
  [/^apps\/server\/src\/services\/sessions\/(?:handoff-brief|transcript-items)\.ts$/, /codeden: "CodeDen"/, WHY.brand],
  ["apps/server/src/services/agent-config/agent-config-service.ts", /file: "CodeDen"/, WHY.brand],
  // --- upstream's Box backend, not offered (docs/harden/UPSTREAM-DEVIATIONS.md)
  ["apps/server/src/execution/box-backups.ts", /"-c", script, "codeden",/, `the name a Box's shell gives its script; ${BOX_OFF}`],
  ["apps/server/src/execution/box-login.ts", /^\s*"codeden",$/, `the name a Box's shell gives its script; ${BOX_OFF}`],
  ["apps/server/src/execution/box-login.ts", /clientInfo: \{ name: "codeden", title: "CodeDen",/, `${WHY.hello}; ${BOX_OFF}`],
  [["apps/server/src/execution/box-backups.ts", "apps/server/src/execution/box-git.ts"], /\/workspace\/home\/\.codeden\/ws/, `the runner's home inside a Box; ${BOX_OFF}`],
  ["apps/server/src/execution/upstash.ts", /BOX_HOME = "\/workspace\/home\/\.codeden"/, `the runner's home inside a Box; ${BOX_OFF}`],
  ["apps/server/src/execution/upstash.ts", /\/node_modules\/codeden\/dist\/|install --no-audit --no-fund codeden@\$\{CODEDEN_VERSION\}|image: `codeden@\$\{CODEDEN_VERSION\}`/, `the package a Box installs to run the runner; ${BOX_OFF}`],
  ["apps/server/src/execution/upstash.ts", /name: `codeden-\$\{spec\.recordId\}`/, `a Box's name; ${BOX_OFF}`],
  ["apps/server/src/execution/sandboxes.ts", /name: `codeden-\$\{r\.id\}`/, `the name of a Box's sign-in request; ${BOX_OFF}`],
].map(allowedEntry);

/**
 * ALLOWED entries for code an open sync brings: `[arrives, files, text, reason]`, where `arrives`
 * is a file that sync adds. They exempt text as ALLOWED does from the start, but count as stale
 * only once `arrives` exists, so they can land before the sync. After the sync has merged, move
 * each into ALLOWED.
 */
// biome-ignore format: one entry per line, read as a table
const ALLOWED_ON_ARRIVAL = [
  // --- upstream 0.15's code (#247)
  ["apps/web/src/components/den/use-den-attention.ts", "apps/web/src/routes/settings.tsx", /^ {4}label: "CodeDen",$/, `${WHY.brand} (the heading of the settings' first group)`],
  ["apps/web/src/components/den/use-den-attention.ts", "apps/web/src/components/den/use-den-attention.ts", /blockingVerb\[kind\] \?\? "CodeDen",/, `${WHY.brand} (a notification's fallback title, the same as in \`live-effects.tsx\`)`],
  ["apps/server/src/services/orchestration/factory-guide.ts", "apps/server/src/services/orchestration/factory-guide.ts", /CodeDen's own \\`\.codeden\/\\` folder/, WHY.project],
  ["apps/server/scripts/tutorial-rehearsal/main.ts", "apps/server/scripts/tutorial-rehearsal/main.ts", /projectsDir: join\(root, "codeden-projects"\)/, "a folder inside the temporary folder of upstream's tutorial rehearsal, a development script that is not shipped: not this install's projects folder"],
  // --- upstream 0.18's code: work kept on this computer (row 9 of docs/harden/UPSTREAM-DEVIATIONS.md)
  [LOCAL_WORK, "packages/contracts/src/local-work.ts", /`codeden:\/\/work\/\$\{encodeURIComponent\(projectId\)\}\/\$\{number\}`/, "the address of a work item kept on this computer, stored with the item and opened inside the app: never registered with the system, so not this install's link scheme"],
  [LOCAL_WORK, "apps/server/src/services/local-work/items.ts", /CommentBy = "user" \| "codeden"/, WHY.commenter],
  [LOCAL_WORK, "apps/server/src/services/github/github-service.ts", /by: CommentBy = "codeden",/, WHY.commenter],
  [LOCAL_WORK, /^apps\/server\/src\/services\/local-work\/(?:factory-port|items|merge|move|service)\.ts$/, /\bcomment\(.*, "codeden"\)/, WHY.commenter],
  [LOCAL_WORK, "apps/web/src/components/den/live/act-words.ts", /item\.server === "codeden"/, WHY.mcp],
  [LOCAL_WORK, "apps/web/src/components/den/live/transcript.ts", /message\.from === "codeden"/, WHY.sender],
  [LOCAL_WORK, "apps/server/src/services/local-work/git.ts", /"update-ref", "-m", "codeden",/, "the reflog message of a merge made on this computer, written into the repository's git data: a stored label, not a command"],
].map(([arrives, ...row]) => ({ arrives, ...allowedEntry(row) }));

/** The ALLOWED_ON_ARRIVAL entries (or `entries`) whose sync is in the tree (read with `readFile`). */
function arrivedAllowances(readFile, entries = ALLOWED_ON_ARRIVAL) {
  return entries.filter((entry) => readFile(entry.arrives) !== null);
}

/** An ALLOWED row as the scanner uses it; its pattern is applied to every match on a line. */
function allowedEntry([file, pattern, reason]) {
  return { file, pattern: new RegExp(pattern.source, `${pattern.flags}g`), reason };
}

/**
 * A script's text without its comments (line breaks kept). Strings and template strings are
 * followed, so a comment opener inside one never hides the code after it, and a comment must
 * start a line or follow a space, so a glob ending in slash-star is not one. When in doubt the
 * text is kept: a comment read as code can only cause a failure, never hide a value.
 */
function withoutComments(text) {
  let out = "";
  let state = "code";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (state === "line" || state === "block") {
      if (ch === "\n") out += ch;
      if (state === "line" ? ch === "\n" : ch === "*" && next === "/") {
        if (state === "block") i++;
        state = "code";
      }
    } else if (state !== "code") {
      out += ch;
      if (ch === "\\" && next !== undefined) out += text[++i];
      else if (ch === state || (ch === "\n" && state !== "`")) state = "code";
    } else if (
      ch === "/" &&
      (next === "/" || next === "*") &&
      (i === 0 || /\s/.test(text[i - 1]))
    ) {
      state = next === "/" ? "line" : "block";
      i++;
    } else {
      if (ch === '"' || ch === "'" || ch === "`") state = ch;
      out += ch;
    }
  }
  return out;
}

/** Lines of `text` with comments blanked, so prose about upstream is never a hit. */
function codeLines(file, text) {
  if (/\.[cm]?[jt]sx?$/.test(file)) return withoutComments(text).split("\n");
  const hash = /\.(?:sh|ya?ml)$|Dockerfile$/.test(file);
  return text.split("\n").map((line) => (hash && /^\s*#/.test(line) ? "" : line));
}

/** True when `where` (a path, a pattern, or a list of them) names `file`. */
const names = (where, file) =>
  Array.isArray(where)
    ? where.some((one) => names(one, file))
    : typeof where === "string"
      ? where === file
      : where.test(file);
const appliesTo = (entry, file) => names(entry.file, file);

/**
 * Upstream identity values used in `text`, after the allowed uses are taken out. Every entry
 * of `allowed` that took something out is added to `used`.
 */
function scan(file, text, used = new Set(), allowed = ALLOWED) {
  const entries = allowed.filter((entry) => appliesTo(entry, file));
  const hits = [];
  codeLines(file, text).forEach((code, index) => {
    if (!/codeden|leonvanzyl|4317/i.test(code)) return;
    let rest = code;
    for (const entry of entries) {
      rest = rest.replace(entry.pattern, (match) => {
        used.add(entry);
        return "\u0000".repeat(match.length);
      });
    }
    for (const rule of RULES) {
      if (rule.pattern.test(rest)) hits.push({ file, line: index + 1, rule, text: code.trim() });
    }
  });
  return hits;
}

/** The entries of `allowed` that took nothing out of any scanned file, as the report lists them. */
function staleEntries(allowed, used) {
  const where = (file) => (Array.isArray(file) ? file.map(String).join(" | ") : String(file));
  return allowed
    .filter((entry) => !used.has(entry))
    .map((entry) => `${where(entry.file)}: ${entry.pattern.source}\n    (${entry.reason})`);
}

function hitReport(hits) {
  const list = hits.map(
    (hit) =>
      `${hit.file}:${hit.line}\n    ${hit.text.slice(0, 160)}\n    Came back: ${hit.rule.back}.\n    Use instead: ${hit.rule.use}.`,
  );
  return `\n\nUpstream's identity is used in product code (${hits.length}). With these, part of this product behaves like upstream CodeDen again. Change each to the fork's value; add it to ALLOWED in scripts/harden/upstream-drift.test.mjs only if it is not the install's identity, with the reason.\n\n${list.join("\n\n")}\n`;
}

/**
 * Where the fork redirected upstream's code to its own channel, derived from the fork's diff
 * against upstream: `[file, what the fork changed there, ...what the file must still contain]`.
 * A name is looked for as a word in the file's code (comments don't count), a pattern as
 * written, and a function is asked.
 */
// biome-ignore format: one entry per line, read as a table
const CALL_SITES = [
  // --- the channel itself
  ["packages/contracts/src/harden-channel.ts", "the one module that names the package, repository and identity", "HARDEN_PACKAGE_NAME", "HARDEN_REPOSITORY", "HARDEN_PRODUCT_NAME", "HARDEN_APP_ID", "HARDEN_HOME_DIRNAME", "HARDEN_PROJECTS_DIRNAME", "HARDEN_KEYCHAIN_SERVICE", "HARDEN_DEEP_LINK_SCHEME", "HARDEN_DEFAULT_PORT", "__CODEHARDEN_PACKAGE__", "__CODEHARDEN_SLUG__", "__CODEHARDEN_PORT__"],
  ["packages/contracts/src/harden-version.ts", "the version line every display uses", "formatHardenVersion", "HARDEN_VERSION", "UPSTREAM_VERSION", "__CODEHARDEN_VERSION__"],
  ["packages/contracts/src/index.ts", "exports the channel, the defaults, the version, the brand modules and the release list", /export \* from "\.\/harden-channel"/, /export \* from "\.\/harden-defaults"/, /export \* from "\.\/harden-version"/, /export \* from "\.\/harden-brand"/, /export \* from "\.\/harden-mark"/, /export \* from "\.\/harden-release-notes"/],
  ["packages/contracts/src/harden-brand.ts", "the wordmark's two parts and the paths of the product's own web icons", "hardenWordmark", "hardenWordmarkHtml", "HARDEN_WEB_ICONS", "HARDEN_PUBLIC_ICON_PATHS", "HARDEN_FAVICON_PATH"],
  ["packages/contracts/src/harden-mark.ts", "the mark's shapes and the brand's colours, written by scripts/harden/brand/make.mjs", "HARDEN_MARK", "HARDEN_BRAND_RED", "HARDEN_BRAND_RED_ON_DARK", "HARDEN_BRAND_WHITE"],
  ["packages/contracts/package.json", "lets the CLI launcher load the channel alone", /"\.\/harden-channel": "\.\/src\/harden-channel\.ts"/],
  ["packages/contracts/src/desktop.ts", "the link scheme the desktop app registers", /DEEP_LINK_SCHEME = HARDEN_DEEP_LINK_SCHEME/],
  ["packages/contracts/src/ws.ts", "the two versions in the health answer and the snapshot", "hardenVersion", "upstreamVersion"],
  // --- every bundle gets both build-time defines
  ["apps/cli/tsdown.config.ts", "injects the version and the channel into the CLI bundle", bothDefinesInEveryBundle],
  ["apps/desktop/tsdown.config.ts", "injects the version and the channel into the desktop bundles", bothDefinesInEveryBundle],
  ["apps/web/vite.config.ts", "injects the version and the channel into the web app", bothDefinesInEveryBundle, /hardenWebIdentity\(\)/],
  // --- home, port, projects folder, keychain
  ["apps/server/src/paths.ts", "the default home folder", /join\(homedir\(\), HARDEN_HOME_DIRNAME\)/],
  ["apps/server/src/services/container.ts", "the default folder for clones", /join\(userHome, HARDEN_PROJECTS_DIRNAME\)/],
  ["apps/server/src/services/secrets.ts", "the keychain service secrets are kept under", /service = HARDEN_KEYCHAIN_SERVICE/],
  ["apps/server/src/security.ts", "the command the locked page tells people to run, that page's title and wordmark, and the product's icons a browser may fetch without a cookie", "HARDEN_NPX_COMMAND", /<title>\$\{HARDEN_PRODUCT_NAME\}<\/title>/, /<h1>\$\{hardenWordmarkHtml\("dark"\)\} is locked<\/h1>/, /\.\.\.HARDEN_PUBLIC_ICON_PATHS,/],
  ["apps/server/src/routes/api.ts", "the versions the server reports", "HARDEN_VERSION", "UPSTREAM_VERSION"],
  ["apps/cli/src/args.ts", "the CLI's default port, home and command in the help (every help line is renamed by `named()`)", /DEFAULT_PORT = HARDEN_DEFAULT_PORT/, "HARDEN_HOME_DISPLAY", "HARDEN_COMMAND", "formatHardenVersion", /export const HELP = named\(`/, helpLinesOnlyInHelp],
  ["apps/cli/src/network-command.ts", "the network command's port comes from the CLI's default, and its usage and hints name the channel's command", /import \{ DEFAULT_PORT \} from "\.\/args"/, /`Usage: \$\{HARDEN_COMMAND\} network /, /`Run: \$\{HARDEN_COMMAND\} password`/],
  ["apps/cli/src/launcher.ts", "the launcher's home, the installed package it may start and the commands it prints", /join\(homedir\(\), HARDEN_HOME_DIRNAME\)/, /pkg\.name !== HARDEN_PACKAGE_NAME/, "HARDEN_PACKAGE_SEGMENTS", "HARDEN_NPX_COMMAND", "HARDEN_UPDATE_COMMAND", "HARDEN_COMMAND", /export \{ HARDEN_PRODUCT_NAME \};/, /`\$\{HARDEN_PRODUCT_NAME\} \$\{pinned\} in /],
  ["apps/cli/src/harden-home.ts", "the notice about the old home", "HARDEN_HOME_DIRNAME", "UPSTREAM_HOME_DIRNAME", "hardenHomeNotice"],
  ["apps/cli/src/cli.ts", "the bare package version is printed for the updater's probe only, and the warning about an installed version that didn't load names the product", /CODEDEN_NO_SWITCH === "1"/, /`\$\{HARDEN_PRODUCT_NAME\} \$\{decision\.version\} failed to load/],
  ["apps/cli/src/main.ts", "the version line of `--version`, and the command in the usage of `runner-link`", "formatHardenVersion", "HARDEN_COMMAND"],
  ["apps/cli/src/commands.ts", "the version line and command name in CLI output", "formatHardenVersion", "HARDEN_COMMAND", /Try: \$\{HARDEN_COMMAND\} --port /],
  ["apps/cli/src/doctor.ts", "the version line, the update command and the install hint in `doctor`", "formatHardenVersion", "HARDEN_UPDATE_COMMAND", /\$\{HARDEN_COMMAND\} doctor --install/],
  ["packages/providers/src/claude/sdk/load.ts", "the command in the hint shown when Claude Code support can't be installed", /\$\{HARDEN_COMMAND\} doctor --install/],
  ["apps/web/src/components/settings/sections-network.tsx", "the command in the Trusted origins hint of Settings › Network access", /\{HARDEN_COMMAND\} network origin add /],
  ["apps/server/src/execution/docker/backend.ts", "the npm package named when the sandbox image can't be built", /from the \$\{HARDEN_PACKAGE_NAME\} package/],
  ["apps/cli/scripts/third-party-notices.mjs", "the package named at the top of the bundled licence notices", /readHardenChannel\(process\.env, \{ quiet: true \}\)\.packageName/],
  // --- defaults the fork sets differently from upstream
  ["packages/contracts/src/harden-defaults.ts", "the provider switch at a usage limit ships off (a person turns it on in Settings › Providers)", /HARDEN_AUTO_SWITCH_ON_LIMIT_DEFAULT = false;/],
  ["packages/contracts/src/settings.ts", "the default of `providers.autoSwitchOnLimit` is the fork's, not upstream's `true`", /autoSwitchOnLimit: z\.boolean\(\)\.default\(HARDEN_AUTO_SWITCH_ON_LIMIT_DEFAULT\),/],
  ["apps/cli/src/update-command.ts", "the update command it prints, and the product's name in every message of the update command", "HARDEN_UPDATE_COMMAND", productNameOnlyByConstant],
  ["apps/cli/src/restart.ts", "the product's name in the messages of the restart into an updated version", productNameOnlyByConstant],
  // --- the decision style: the PM's and the orchestrator's prompt get the fork's block, a setting in Settings › General
  ["packages/contracts/src/index.ts", "exports the decision style setting", /export \* from "\.\/harden-decision-style"/],
  ["packages/contracts/src/settings.ts", "the fork's own settings, the decision style among them", /harden: HardenSettings\.prefault\(\{\}\),/],
  ["apps/server/src/services/sessions/launcher.ts", "the PM's and the orchestrator's system prompt get the decision style's block after upstream's role prompt, and an agent session of a project in verification mode gets the project's verification lessons (the session, the fourth argument; learning loop, call site 5)", "withDecisionGuidance", /withDecisionGuidance\(\s*codedenSystemPrompt\(session, project\),\s*session\.role,\s*this\.deps\.decisionStyle\?\.\(\),\s*session,?\s*\)/],
  ["apps/server/src/services/container.ts", "the launcher reads the decision style from the settings", /decisionStyle: \(\) => opts\.settings\.get\(\)\.harden\.decisionStyle,/],
  ["apps/server/src/services/harden/pm-guidance.ts", "the guidance itself, on unless Report everything is chosen", "PM_DECISION_GUIDANCE", "ORCHESTRATOR_DECISION_GUIDANCE", "withDecisionGuidance", /if \(style !== "resolve"\) return null;/],
  ["apps/web/src/components/settings/sections-core.tsx", "the Decision style section in Settings › General", /<DecisionStyleSettingsSection \/>/],
  ["apps/web/src/components/settings/sections-core.tsx", "the switches for the factory's app preview and for moving the person's checkout, in Settings › General (docs/harden/UPSTREAM-DEVIATIONS.md)", holds("<FactoryAppPreviewSettingsSection />")],
  // --- owner grants: one yes from the user covers finishing the work (harden/owner-grants/; docs/codeharden-owner-grants.md)
  ["packages/contracts/src/index.ts", "exports the owner grants", /export \* from "\.\/harden-owner-grants"/],
  ["packages/contracts/src/events.ts", "the events of an owner grant", /"owner\.grant\.created"/, /"owner\.grant\.ended"/],
  ["packages/contracts/src/input.ts", "the server's mark on a message the user sent, and from which computer", /fromThisComputer: z\.boolean\(\)\.optional\(\)/],
  ["apps/server/src/routes/sessions.ts", "a message and a steer the user sends are marked by the server, whatever the client says", "hardenOwnerInput"],
  ["apps/server/src/routes/orchestration.ts", "a message to the orchestrator or a PM is marked by the server, whatever the client says", "hardenOwnerInput"],
  ["apps/server/src/services/sessions/outbox.ts", "a queued message that was edited no longer counts as written on this computer", "hardenEdited"],
  ["apps/server/src/events/workbench-projection.ts", "the same for the stored queue", "hardenEdited"],
  ["apps/server/src/events/projector.ts", "the owner grants' table is written with their events", "applyOwnerGrantProjection"],
  ["apps/server/src/db/schema.ts", "the fork's own tables", /export \* from "\.\/schema-harden"/],
  ["apps/server/src/services/orchestration/orchestration-service.ts", "each manager's turn is recorded with who started it, and its digest lists its live grants", /this\.ownerGrants\.turns\.begin\(/, "withOwnerGrants"],
  ["apps/server/src/services/orchestration/prompts.ts", "both managers are told that one yes is enough, and what stays with the user", "OWNER_REQUESTS", "OWNER_REQUESTS_ORCHESTRATOR"],
  ["apps/server/src/mcp/tools/index.ts", "the managers' tools for what the user asked for", "hardenOwnerTools"],
  ["apps/server/src/mcp/tools/pm/automation-edit.ts", "an automation a PM changes stays on only under a grant that covers it", "hardenEditUnderGrant", /switchOffOnChange: !granted,/],
  ["apps/server/src/mcp/tools/pm/inbox.ts", "a PM never closes a message that tells the user what was done for them", "isOwnerNotice"],
  ["apps/server/src/mcp/tools/factory-setup/mode.ts", "a mode, auto-merge or budget the user's own words name is switched without a second question", "hardenModeNamed", /if \(!named\) assertUserAsked\(/],
  ["apps/server/src/services/factory/setup-mode.ts", "the same, where the question is asked", /if \(hardenNamed \|\| !doesMore\(change\)\)/],
  ["apps/server/src/services/factory/setup-guide.ts", "the same, passed on", /this\.mode\.switch\(projectId, req, turn, signal, hardenNamed\)/],
  ["apps/server/src/routes/api.ts", "the page's list of live grants, and ending one", "hardenOwnerGrantRoutes"],
  ["apps/server/src/server.ts", "the managers' changes go through the app's own routes", "hardenOwnerApi"],
  ["apps/web/src/components/settings/sections-core.tsx", "the live owner grants in Settings › General", /<OwnerGrantsSettingsSection \/>/],
  // --- agent CLIs the fork keeps off until turned on (harden/agent-clis.ts; docs/harden/UPSTREAM-DEVIATIONS.md)
  ["apps/web/src/components/settings/sections-core.tsx", "the switches for the Antigravity CLI and a repository's agent config, in Settings › General", holds("<AgentClisSettingsSection />")],
  ["apps/server/src/services/sessions/launcher.ts", "a session doesn't start on an agent CLI the fork keeps off, and gets the person's yes for a repository's agent config", holds('import { hardenProviderGate, hardenSessionOptions } from "../../harden/agent-clis";'), holds("hardenProviderGate(session.provider, this.deps.hardenSettings?.());"), holds("...hardenSessionOptions(this.deps.hardenSettings?.()),")],
  ["apps/server/src/services/container.ts", "the launcher reads the fork's settings for the agent CLIs", holds("hardenSettings: () => opts.settings.get().harden,")],
  ["packages/contracts/src/provider.ts", "the session option that carries the person's yes for a repository's agent config", holds("hardenWorkspaceConfig: z.boolean().optional(),")],
  // --- the sandbox in Docker: one Docker is shared by every product on the machine
  ["apps/server/src/execution/docker/args.ts", "the sandbox image's name (a prod preview's with a tag of its own, so it never replaces the installed app's) and the labels on images, containers and volumes", /`\$\{HARDEN_APP_SLUG\}-runner:\$\{hardenRunnerImageTag\(version\)\}`/, /install: `\$\{HARDEN_APP_SLUG\}\.install`/, /build: `\$\{HARDEN_APP_SLUG\}\.build`/],
  ["apps/server/src/execution/docker/backend.ts", "the names of sandbox containers (and through them their volumes)", /`\$\{HARDEN_APP_SLUG\}-\$\{recordId\}`/],
  // --- self-update: only the channel's package, only the fork's releases
  ["apps/server/src/services/updates/app-dir.ts", "the package self-update installs and may run", /PACKAGE_NAME = HARDEN_PACKAGE_NAME/, /pkg\.name !== PACKAGE_NAME/],
  ["apps/server/src/services/updates/registry.ts", "the registry lookup and the release notes links", /registryPackagePath\(PACKAGE_NAME\)/, "hardenReleaseUrl", "hardenReleaseApiUrl", "hardenChangelogUrl", "hardenVersionOf"],
  ["apps/server/src/services/updates/installer.ts", "what npm is asked to install", /`\$\{PACKAGE_NAME\}@\$\{version\}`/],
  ["apps/server/src/services/updates/desktop.ts", "where desktop installers are downloaded from, the product's name in the restart hint, and \"What's new\" listing every release since the running one", /DESKTOP_RELEASES_URL = hardenLatestReleaseUrl\(\)/, productNameOnlyByConstant, /hardenRunningVersion\("desktop", this\.current, version\)/, /fetchHardenReleaseNotes\(version, running,/],
  ["apps/server/src/services/updates/service.ts", "the manual install command, the product's name in the update messages, what a source build compares the registry's version with, and \"What's new\" listing every release since the running one", "HARDEN_INSTALL_COMMAND", productNameOnlyByConstant, /isNewerVersion\(this\.latest, hardenUpdateBaseline\(this\.host\.source, current, this\.latest\)\)/, /hardenRunningVersion\(this\.host\.source, this\.current, version\)/, /fetchHardenReleaseNotes\(version, running,/],
  ["apps/server/src/services/updates/harden-release-list.ts", "the changelog \"What's new\" reads every skipped release from, only from the fork's repository", "hardenChangelogUrl", "hardenReleaseTag", "hardenChangelogPageUrl", "hardenUpdateBaseline"],
  ["packages/contracts/src/updates.ts", "the release notes carry the list of every release since the running one", /releases: HardenReleaseList\.nullable\(\)\.optional\(\),/],
  ["apps/server/src/services/updates/harden-baseline.ts", "a source build compares the registry's version with the CodeHarden version it was made from, not with upstream's package version", "hardenUpdateBaseline", "HARDEN_VERSION", "hardenNpmVersion", /source !== "source"/],
  // --- desktop app and its packaging
  ["apps/desktop/electron-builder.config.mjs", "the installer's app id, names, link scheme, update feed and app icon (the product's own, not upstream's build/icon.png); the channel is read without options, so HARDEN_RELEASE_PACK alone decides whether it is strict; afterPack checks the packed app carries the runner bundle the stage had (cloud sandboxes from the desktop app), and keeps a Mac app to its own architecture's native files", /checkPackedRunnerBundle\(context\.packager\.info\.appDir, join\(resources, "app"\)\);/, /pruneMacModules\(join\(app, "Contents", "Resources", "app", "node_modules"\), arch\);\n {2}checkMacArch\(app, arch\);/, /^const channel = readHardenChannel\(\);$/m, /^ {2}appId,$/m, /^ {2}productName,$/m, /schemes: \[slug\]/, /owner: channel\.owner, repo: channel\.repo/, /executableName: productName/, /executableName: slug/, /shortcutName: productName/, /icon: "build\/harden\/icon\.icns"/, /icon: "build\/harden\/icon\.ico"/, /icon: "build\/harden\/icons"/],
  ["apps/desktop/scripts/package.mjs", "the staged app's name and version, the runner bundle staged beside it (the npm package's files, for cloud sandboxes), and installers packed as a release: the signal is set before the channel is read and before the builder configuration (which reads it too) is loaded", /^stageDesktopRunnerBundle\(root, stage, channel\);$/m, /if \(!values\.dir\) process\.env\[RELEASE_PACK_VARIABLE\] = "1";\nconst channel = readHardenChannel\(\);\s*const \{ default: config, keyringBinary \} = await import\("\.\.\/electron-builder\.config\.mjs"\);/, /name: channel\.slug/, /productName: channel\.productName/, /npmVersion\(readHardenVersion\(\)\)/],
  ["apps/desktop/scripts/check-mac-signature.sh", "finds the app by its own name, starts only the app for the machine's real processor (a shell in Rosetta is told the wrong one), and leaves none of the app's processes behind (found by the check folder's unique name, which every form of its path holds)", "app_in", "CFBundleExecutable", holds('host="$(host_arch)"'), holds('if [ "$archs" != "$host" ]; then'), /pkill -KILL -f "\$\{work##\*\/\}\/"/],
  ["apps/desktop/src/main/args.ts", "the desktop app's default port and home", /DEFAULT_PORT = HARDEN_DEFAULT_PORT/, /join\(home, HARDEN_HOME_DIRNAME\)/],
  ["apps/desktop/src/main/main.ts", "the app's name, About panel and Windows app id", /app\.setName\(HARDEN_PRODUCT_NAME\)/, /setAppUserModelId\(HARDEN_APP_ID\)/, "hardenAboutPanel"],
  ["apps/desktop/src/main/harden-display.ts", "the window title (the page name it replaces is the product name) and About panel", "hardenWindowTitle", "hardenAboutPanel", /PAGE_NAME = HARDEN_PRODUCT_NAME/],
  ["apps/desktop/src/main/connection.ts", "the longer server startup deadline for the x64 build under Rosetta", /startupTimeoutMs: hardenServerStartupTimeoutMs\(\)/],
  ["apps/desktop/src/main/window.ts", "the window title, and the product's name on the recovery page", "hardenWindowTitle", productNameOnlyByConstant],
  ["apps/desktop/src/main/diagnostics-menu.ts", "the default file name Export Diagnostics offers, and the product's name in its error", /`\$\{HARDEN_APP_SLUG\}-diagnostics\.json`/, productNameOnlyByConstant],
  ["apps/desktop/src/main/desktop-app.ts", "the app's name, version line and docs links, its own tray, menu-bar and window icons, and the quit watchdog that still ends the app after Electron closed its handles (issue #79)", /from "\.\/harden-exit"/, "HARDEN_PRODUCT_NAME", "formatHardenVersion", "hardenDocsUrl", "hardenVersionOf", /"harden\/trayTemplate\.png" : "harden\/tray\.png"/, bothWindowIconsAreTheForks],
  ["apps/desktop/src/main/menu.ts", "the app's name in the menu (Retry Loading included)", productNameOnlyByConstant],
  ["apps/desktop/src/main/tray.ts", "the app's name in the tray", "HARDEN_PRODUCT_NAME"],
  ["apps/desktop/src/main/tray-view.ts", "the app's name and version in the tray menu", "HARDEN_PRODUCT_NAME", "hardenVersionOf"],
  ["apps/desktop/src/server/serve.ts", "the name and version line of the server the app hosts", "HARDEN_PRODUCT_NAME", "formatHardenVersion"],
  // --- web UI
  ["scripts/harden/web-identity.mjs", "the build step that names the page (its start-up text included) and the web manifest after the product and points them at its icons", /readHardenChannel\(env, options\)/, "productName", "titledHtml", "STARTUP_FALLBACK", "namedManifest", "brandedHtml", "brandedManifest", "HARDEN_ICONS"],
  ["apps/web/index.html", "the places the build puts the product name in (the page title, the home-screen title, the start-up text) and the icon links it points at the product's icons", /<title>[^<]+<\/title>/, /name="apple-mobile-web-app-title" content="/, /rel="manifest" href="\/manifest\.webmanifest"/, /<link rel="icon"[^>]* href="/, /<link rel="apple-touch-icon" href="/, startupTextNamesTheProduct],
  ["apps/web/src/components/common/app-error-boundary.tsx", "the product's name on the page shown when the web app can't start", productNameOnlyByConstant],
  ["apps/web/public/manifest.webmanifest", "the installed web app's name and icons, which the build replaces with the product's; a build does not fail when this file is gone", /"name": "/, /"short_name": "/, /"icons": \[/],
  ["apps/web/src/lib/attention/title.ts", "the tab title, bare, counted and waiting", /APP_TITLE = HARDEN_PRODUCT_NAME/, /Waiting on you · \$\{APP_TITLE\}/],
  ["apps/web/src/lib/platform.ts", "the tab title the badge falls back to, and the icon of browser notifications", /document\.title : HARDEN_PRODUCT_NAME/, /icon: HARDEN_FAVICON_PATH/],
  ["apps/server/src/routes/static.ts", "the title of the page served when the web UI is not built", /<title>\$\{HARDEN_PRODUCT_NAME\}<\/title>/, /hardenWordmarkHtml\("light"\)/],
  ["apps/web/src/components/shell/unauthorized.tsx", "the command the locked page tells people to run, and the wordmark in its heading", "HARDEN_NPX_COMMAND", /<Wordmark \/>/],
  // --- the logo and the wordmark
  ["apps/web/src/components/shell/logo.tsx", "the logo: the product's mark (a shield), not upstream's", "HARDEN_MARK", "HARDEN_BRAND_RED", "HARDEN_BRAND_WHITE"],
  ["apps/web/src/components/shell/wordmark.tsx", "the product name as the brand, in two colours", "hardenWordmark", /text-brand-text/],
  ["apps/web/src/index.css", "the brand's colour tokens (written by scripts/harden/brand/make.mjs)", /@import "\.\/harden-brand\.css";/],
  ["apps/web/src/harden-brand.css", "the brand's colour tokens for both themes", /--color-brand-text: var\(--brand-text\)/, /--brand: #[0-9a-f]{6};/, /\.dark \{\n {2}--brand-text: #[0-9a-f]{6};/],
  ["apps/web/src/components/shell/sidebar/sidebar.tsx", "the wordmark beside the logo in the sidebar", /<Wordmark className=/],
  ["apps/web/src/components/shell/sign-in.tsx", "the wordmark in the sign-in heading", /Sign in to <Wordmark \/>/],
  ["apps/web/src/routes/setup.tsx", "the wordmark in the first-run heading", /Welcome to <Wordmark \/>/],
  ["apps/web/src/lib/api/updates-api.ts", "the mock client's release notes (the fork's release links and demo releases), and the product's name in its update message", "hardenMockReleaseNotes", productNameOnlyByConstant],
  ["apps/web/src/lib/api/mock/workbench-api.ts", "the mock UI's offered update (`?mock-update`) is from one CodeHarden version to a later one", /current: mockUpdate \? HARDEN_MOCK_UPDATE\.current/, /latest: mockUpdate \? HARDEN_MOCK_UPDATE\.latest/],
  ["apps/web/src/components/shell/update-banner.tsx", "the product's name in the update banner, in each of its states, and the fork's \"What's new\" with every release since the running one", productNameOnlyByConstant, /\{HARDEN_PRODUCT_NAME\} \{view\.version\} is available\./, /\{HARDEN_PRODUCT_NAME\} updated to \{view\.version\}\./, /import \{ WhatsNewDialog \} from "@\/components\/harden\/whats-new\/whats-new-dialog";/],
  ["apps/web/src/components/shell/whats-new-dialog.tsx", "the product's name in the title of \"What's new\"", productNameOnlyByConstant, /What's new in \{HARDEN_PRODUCT_NAME\} \{version\}/],
  ["apps/web/src/components/settings/update-mode.tsx", "the product's name in the help of the Updates setting", productNameOnlyByConstant],
  ["apps/web/src/lib/factory-guide.ts", "docs links", "hardenDocsUrl"],
  ["apps/web/src/routes/settings.tsx", "the version line in Settings, its name as the wordmark", "formatHardenVersion", /<WordmarkLine text=\{versionLine\} \/>/],
  // --- Secure Foundation: the add-project option, slotted into upstream's files
  ["apps/web/src/components/setup/add-project-dialog.tsx", "the Secure Foundation option in the add-project dialog", /<SecureFoundationSlot \/>/],
  ["apps/web/src/routes/project.tsx", "the Secure Foundation setup status on the project page", /<SecureFoundationStatus projectId=\{projectId\} \/>/],
  ["apps/web/src/lib/api/http-client.ts", "the web client's Secure Foundation calls", /secureFoundation: httpSecureFoundationApi\(http\)/],
  ["apps/server/src/routes/api.ts", "the Secure Foundation routes", /\.route\("\/secure-foundation", secureFoundationRoutes\(s\)\)/],
  ["apps/server/src/services/container.ts", "the Secure Foundation service", /secureFoundation: createSecureFoundation\(/],
  ["apps/server/src/services/container.ts", "where Secure Foundation keeps the answers a dev preview depends on: the app's home", /secureFoundation: createSecureFoundation\(\{\n\s+exec,\n\s+home: opts\.paths\.home,/],
  ["packages/contracts/src/index.ts", "exports the contract of a Secure Foundation project's dev preview", /export \* from "\.\/secure-foundation-dev-preview"/],
  ["packages/contracts/src/index.ts", "exports the contract of the repository secrets a Secure Foundation project's workflows need", /export \* from "\.\/secure-foundation-repo-secrets"/],
  ["apps/server/src/services/orchestration/orchestration-service.ts", "a quiet Secure Foundation project's manager is not woken", /if \(holdsPmWakes\(this\.deps, projectId\)\) return "empty";/],
  ["apps/server/src/services/secure-foundation/index.ts", "the template comes from the fork's configuration, never from a request", "HARDEN_TEMPLATE_REPOSITORY", "HARDEN_TEMPLATE_BRANCH", "hardenTemplateUrl"],
  ["packages/contracts/src/harden-channel.ts", "the Secure Foundation template in the fork's configuration", "HARDEN_TEMPLATE_REPOSITORY", "HARDEN_TEMPLATE_BRANCH", "__CODEHARDEN_TEMPLATE_REPOSITORY__", "__CODEHARDEN_TEMPLATE_BRANCH__"],
  ["packages/contracts/src/provider.ts", "the capability the setup brief reads instead of a provider id", "projectCommands"],
  ["packages/providers/src/claude/adapter.ts", "the provider that runs project command files says so", /projectCommands: true/],
  // --- The upstream-sync review automations: fork-only, offered from upstream's automation service
  ["packages/contracts/src/index.ts", "exports the list of the shipped upstream-sync review automations", /export \* from "\.\/harden-sync-automations"/],
  ["apps/server/src/services/automations/automation-service.ts", "a hardened fork's project is given the upstream-sync reviews (off) at start, on a project change and when an automation is deleted", /this\.hardenSync = new HardenSyncAutomations\(/, /this\.sources\.start\(\);\n\s+this\.offerHardenSync\(\);/, /e\.type === "automation\.deleted"\)\) \{\n\s+this\.offerHardenSync\(\);/, /this\.hardenSync\.offer\(\);/],
  ["apps/server/src/services/harden/sync-automations.ts", "the reviews go only to a recognised checkout, always off, never beside an automation with the same work key and never back after a deletion", "isHardenedForkCheckout", "HARDEN_SYNC_AUTOMATIONS", /enabled: false,/, "wasDeleted"],
  // --- Dev preview: a fork-only feature, slotted into upstream's files one line at a time
  ["packages/contracts/src/index.ts", "exports the dev preview's contracts", /export \* from "\.\/dev-preview"/],
  ["apps/server/src/routes/api.ts", "the dev preview routes", /\.route\("\/dev-preview", devPreviewRoutes\(s\)\)/],
  ["apps/server/src/services/container.ts", "the dev preview service", /devPreview: createDevPreview\(/],
  ["apps/server/src/server.ts", "the dev preview starts with the server (ending what a crash left) and stops every preview when the server closes", /services\.devPreview\.start\(\{ port \}\)/, /await services\.devPreview\.stop\(\)/],
  ["apps/server/src/routes/dev-preview.ts", "setting commands and starting previews are refused to other devices", "requireLocal", "isRemoteRequest", "SetDevPreviewRequest"],
  ["packages/providers/src/harden/dev-preview/process.ts", "a preview's processes get a terminal's environment, without the app's own variables (the shared engine the server's process.ts re-exports and the sandbox runner uses)", "agentEnv", "defaultShell"],
  ["apps/server/src/services/dev-preview/process.ts", "the server's previews run through the shared engine", holds('} from "@codeden/providers";'), "spawnPreview", "stopFamily"],
  ["apps/web/src/components/thread/thread-view.tsx", "the dev preview bar under a thread's header", /<DevPreviewBar session=\{session\} \/>/],
  ["apps/web/src/components/thread/thread-view.tsx", "a session's composer, disabled with the reason when it continues elsewhere, is being handed over or is held by a security notice", holds("<HardenComposerLock session={session}>"), holds("</HardenComposerLock>")],
  // --- timestamps on a conversation's messages and turns (components/harden/message-time/)
  ["apps/web/src/components/thread/timeline-row.tsx", "the time under a user's message, at the left end of a finished turn's line (with the unseen copy at its right end that keeps the summary centred) and beside a running turn's Working", holds("<UserMessageTime at={row.createdAt}>"), holds("<TurnLine turn={row.turn}>"), holds("<TurnEndTime turn={turn} />"), holds("<TurnEndTime turn={turn} spacer />"), holds("<TurnStartedTime startedAt={startedAt} />")],
  ["apps/web/src/lib/transcript/reducer.ts", "an item keeps the time its event was stored, from the snapshot and from live events", holds("createdAt?: string;"), holds("createdAt: r.createdAt,"), holds("createdAt: existing?.createdAt ?? ts")],
  ["apps/web/src/lib/transcript/apply-transcript.ts", "an item from a session watch keeps its stored time", holds("createdAt: r.createdAt,")],
  ["apps/web/src/lib/transcript/timeline.ts", "a user's message row carries its item's stored time", holds('type: "user"; item: ItemOf<"user_message">; createdAt?: string'), holds("createdAt: entry.createdAt")],
  ["apps/web/src/components/orchestration/role-chat.tsx", "the dev preview bar on a PM thread that hasn't started", /<DevPreviewPmBar projectId=\{role === "pm" \? projectId : null\} \/>/],
  ["apps/web/src/routes/project.tsx", "the dev preview section of a project's settings", /<DevPreviewProjectSettings project=\{project\} \/>/],
  ["apps/web/src/routes/settings.tsx", "the dev preview limits in the app's settings", /render: \(\) => <DevPreviewLimitsSettings \/>/],
  ["apps/web/src/lib/api/http-client.ts", "the web client's dev preview calls", /devPreview: httpDevPreviewApi\(http\)/],
  // --- Dev Servers: the page that lists every dev preview and stops them, a fork-only page in upstream's sidebar and router
  ["packages/contracts/src/index.ts", "exports the Dev Servers page's contracts", /export \* from "\.\/dev-servers"/],
  // Upstream 0.15 (#247) moves Usage into sidebar-footer.tsx, which CALL_SITES_ON_ARRIVAL checks. So: the entry is under Usage here, or Usage is not here and the footer is shown. After the sync, only the footer's row stays.
  ["apps/web/src/components/shell/sidebar/sidebar.tsx", "the Dev Servers entry, directly under Usage in the sidebar", /<span className="flex-1">Usage<\/span>\n\s+<\/NavRow>\n\s+<DevServersNavRow \/>|^(?![\s\S]*>Usage<)[\s\S]*<SidebarFooter \/>/],
  ["apps/web/src/router.tsx", "the Dev Servers page, as a lazy route", /import\("@\/components\/harden\/dev-servers\/page"\)/, /path: "\/dev-servers", component: DevServersPage/],
  // --- Verification records: fork-only contracts (docs/codeharden-verification-design.md §5, call site 1)
  ["packages/contracts/src/index.ts", "exports the verification records' and settings' contracts", /export \* from "\.\/harden-verification"/, /export \* from "\.\/harden-verification-api"/],
  // --- A fork's pull request head fetched into a sandboxed reviewer's clone (phase 2a)
  ["packages/contracts/src/index.ts", "exports the contract of the runner's pull request head fetch", /export \* from "\.\/harden-verification-fetch";/],
  ["apps/runner/src/commands.ts", "the runner fetches a fork's pull request head for a sandboxed reviewer (`harden.git.fetchPr`)", holds('case "harden.git.fetchPr":')],
  // --- Verification mode and the on-request path (phase 2a, call site 2)
  ["apps/server/src/mcp/tools/index.ts", "the PM's verify_pull_request and get_verification, and the reviewer's submit tool", /import \{ hardenVerificationTools \} from "\.\.\/\.\.\/harden\/verification\/tools";/, /\.\.\.hardenVerificationTools,/],
  // --- The Verification page under the Dashboard (phase 3, call site 3)
  ["apps/web/src/router.tsx", "the Verification page, as a lazy route under the Dashboard", /import\("@\/components\/harden\/verification\/page\/page"\)/, /path: "\/dashboard\/verification",\n\s+component: VerificationPage,/],
  // --- Verification's preflight before a pull request exists (phase 2b, call site 7)
  ["apps/server/src/mcp/tools/github/create-pull-request.ts", "create_pull_request asks preflight before it commits, pushes or opens anything", /import \{ hardenPreflight \} from "\.\.\/\.\.\/\.\.\/harden\/verification\/preflight-hook";/, /const preflight = await hardenPreflight\(services, sessionId, input\);\n\s+if \("answer" in preflight\) return preflight\.answer;\n\s+const result = await services\.github\.createPullRequest\(sessionId, input\);/],
  // --- The learning loop: verification lessons in the factory's briefs (phase 5, call site 4; call site 5 is the launcher's withDecisionGuidance entry)
  ["apps/server/src/services/factory/lessons.ts", "the factory's builders and reviewers get the verification lessons in briefs after the factory's own, within its 20 places", /import \{ withVerificationBriefLessons \} from "\.\.\/\.\.\/harden\/verification\/brief-lessons";/, /return withVerificationBriefLessons\(\n\s+projectId,\n\s+lessonsInForce\(ctx, projectId\)/],
  // --- The Dashboard: a fork-only page in upstream's sidebar and router, with its own API (docs/codeharden-dashboard.md)
  ["packages/contracts/src/index.ts", "exports the Dashboard's contracts", /export \* from "\.\/harden-dashboard"/, /export \* from "\.\/harden-dashboard-scores"/],
  ["apps/server/src/routes/api.ts", "the Dashboard's routes", /\.route\("\/harden\/dashboard", hardenDashboardRoutes\(s\)\)/],
  ["apps/server/src/harden/dashboard/routes.ts", "the Dashboard's routes sit behind /api's sign-in and refuse what is this computer only", "isRemoteRequest", "DashboardService"],
  ["apps/web/src/components/shell/sidebar/sidebar.tsx", "the Dashboard entry, directly above the Inbox in the sidebar", /<DashboardNavRow \/>\n\s+<NavRow href="\/inbox"/],
  ["apps/web/src/components/shell/sidebar/project-group.tsx", "the Project manager row, first under every unfolded project, and the only one highlighted on its page", /const active = useProjectRowActive\(project\.id, open\);/, /\{open && \(\n\s+<div className=\{childGroup\}>\n\s+<PmRow projectId=\{project\.id\} sessions=\{sessions\} \/>/],
  ["apps/web/src/router.tsx", "the Dashboard page, as a lazy route", /import\("@\/components\/harden\/dashboard\/page"\)/, /path: "\/dashboard", component: DashboardPage/],
  ["apps/web/src/lib/api/client.ts", "the web client has the Dashboard's calls", holds("readonly dashboard: DashboardApi;")],
  ["apps/web/src/lib/api/http-client.ts", "the web client's Dashboard calls", /dashboard: httpDashboardApi\(http\)/],
  ["apps/web/src/lib/api/mock/index.ts", "the mock client's Dashboard scenario, loaded on first use (kept out of the entry's chunks)", /dashboard: lazyMockDashboardApi\(\),/],
  ["apps/server/src/harden/dashboard/actions.ts", "an upstream sync is never merged from the dashboard, and a merge pins the head and the facts shown", /"sync_no_merge"/, /"head_changed"/, /"state_changed"/, /"merge_blocked"/],
  ["apps/server/src/server.ts", "the Dashboard's trend replay doesn't outlive a server that closes", /stopHardenDashboard\(services\);/],
  // --- Paths with unusual characters (a newline, zero-width, right-to-left override) are protected
  ["apps/server/src/services/factory/policy.ts", "the factory's protected-path check treats paths with unusual characters as protected", /: unusualPathWhy\(path\);/, /import \{ unusualPathWhy \} from "\.\.\/\.\.\/harden\/unusual-paths";/],
  // --- A new project's scheduled starter automations: staggered start times, set where upstream creates the starter set
  ["apps/server/src/services/automations/definitions.ts", "a new starter automation is created with the next free start time among the active projects' copies (as part of its creation, not as an edit)", /const trigger = staggeredStarterTrigger\(template, project, this\.deps\.projects\.list\(\), /, /this\.create\(\{ templateId: template\.id, projectId, enabled: enable, trigger \}, \{ id \}\)/],
  ["apps/server/src/services/harden/starter-stagger.ts", "the rule itself: 10-minute steps, only plain minute and hour fields, never past midnight, archived projects and the project itself take no slot", "staggeredCron", "STAGGER_STEP_MINUTES = 10", "MINUTES_PER_DAY", /other\.id === project\.id \|\| other\.archivedAt !== null/],
  // --- OpenCode sessions: slash commands are plain prompts in this fork for now
  ["packages/providers/src/opencode/commands.ts", "the commands OpenCode lists pass the fork's switch before they are reported or routed", /commands = hardenListedCommands\(/],
  ["packages/providers/src/opencode/harden-commands.ts", "the switch itself, off in the product", "hardenListedCommands", /^let run = false;$/m],
  // --- OpenCode: a project's own config (opencode.json in the project's checkout) is not used for now
  ["packages/providers/src/opencode/adapter.ts", "OpenCode's capabilities pass the fork's switch, so `projectModels` is reported off", /return hardenOpenCodeCapabilities\(\{ \.\.\.capabilities \}\);/],
  ["packages/providers/src/opencode/project-models.ts", "a project's model list is the usual one, made without reading the project, while the switch is off", /if \(!hardenUsesProjectConfig\(\)\) return \{ models: this\.deps\.global\(\), warnings: \[\] \};/],
  ["packages/providers/src/opencode/session.ts", "a session reads no project config: its project folder passes the fork's switch first", /const projectDir = hardenProjectDir\(this\.opts\.projectDir\);/, /\? readProjectConfig\(projectDir, \{ skipIn: this\.opts\.cwd \}\)/],
  ["packages/providers/src/opencode/server.ts", "the server's environment fills in no project config's `{env:…}` values while the switch is off", /projectConfig && hardenUsesProjectConfig\(\) \? substituteEnv\(projectConfig, env\)/],
  ["packages/providers/src/opencode/harden-project-config.ts", "the switch itself, off in the product", "hardenUsesProjectConfig", "hardenOpenCodeCapabilities", "hardenProjectDir", /^let use = false;$/m],
  // --- fixes the fork carries in upstream's files until upstream has its own. Each has tests of its own (packages/providers/test/harden-risk-stricter.test.ts, harden-scan.test.ts; apps/server/test/harden-factory-hold.test.ts, harden-update-install-env.test.ts): when upstream's fix replaces one in a sync and those tests still pass, take upstream's form and remove the entry.
  ["packages/providers/src/policy/harden-scan.ts", "the fork's reading of quoted strings and two-part patterns in one pass, the longest command the classifier reads and the work limit (a command's verdict cut short is read again without the extra readings, and the more severe one counts)", "quotedSpans", "followedBy", "MAX_COMMAND_CHARS", "TOO_LONG", "MAX_WORK_CHARS", "TOO_INVOLVED", "bounded", "spend", holds("if (error instanceof WorkLimit || error instanceof RangeError) {"), holds("const risks = [first as RiskAssessment, ...added()];"), holds("if (found) risks.push(TOO_INVOLVED_HOME);"), holds("if (tooLargePattern(error)) {"), "judgedFile", "folderBudget", "extraReading", "freshPass"],
  ["packages/providers/src/policy/risk.ts", "a command longer than the limit, or too involved to read, asks instead of being read or failing (both readings of a prod preview are one judgement, each with a work limit of its own); the download check reads its two parts in one pass; the file tools' checks are exported with a length and work limit of their own", holds("if (command.length > MAX_COMMAND_CHARS) return TOO_LONG;"), holds("return freshPass(() => classifyWithin(command, given), TOO_INVOLVED);"), holds("return bounded(() => previewGuarded(command, given), TOO_INVOLVED, command);"), holds("followedBy("), lacks("[^|]*\\b(irm|iwr"), holds('export { classifyGlob, classifyRead, classifyWrite } from "../harden/file-judgements";'), lacks('export { classifyFetch, classifyGlob, classifyRead, classifyWrite } from "./targets";')],
  ["packages/providers/src/claude/tools.ts", "the Grep tool is judged with a length and work limit of its own", holds('return judgedFile([target ?? "", filter ?? ""], () => grepRisk(target, filter, ctx));')],
  ["packages/providers/src/policy/run-folder.ts", "the folders a command runs in are read within a bound (past it the command asks), not in time with the cube of its length", holds("const budget = folderBudget();"), holds("budget.words(tokens.length - k);"), holds("budget.folders(out.length);")],
  ["packages/providers/src/policy/run-folder.ts", "the words of a command ssh runs on another computer name no folder here", holds("const local = redefined ? tokens.length : localWords(tokens);"), holds("if (k >= local) break;")],
  ["packages/providers/src/policy/read-only.ts", "a command longer than the limit is refused in a read-only session", holds("if (command.length > MAX_COMMAND_CHARS) {")],
  // --- the read-only allowlist leaves an operator inside quotes alone where every shell that may run the command reads the quotes the same (packages/providers/src/policy/harden-read-only-split.ts; tests in packages/providers/test/harden-read-only-split.test.ts)
  ["packages/providers/src/policy/harden-read-only-split.ts", "the quote-aware split and the shell option it reads", "hardenReadOnlySplit", "HardenReadOnlyOptions", "ReadOnlyShell"],
  ["packages/providers/src/policy/read-only.ts", "the allowlist splits a command through the fork's quote-aware split, and its options carry the shell", holds("const simples = hardenReadOnlySplit(command, options, splitCommands, unquoted);"), holds("export interface ReadOnlyCommandOptions extends HardenReadOnlyOptions {")],
  ["packages/providers/src/claude/permissions.ts", "Claude's Bash tool is a POSIX shell and its PowerShell tool PowerShell, for the read-only split", holds('shell: toolName === "PowerShell" ? "powershell" : "posix",')],
  ["packages/providers/src/harden/acp-read-only-shell.ts", "an ACP agent's read-only shell is POSIX off Windows, and unknown on Windows where cmd may strip quotes", "hardenAcpReadOnlyShell"],
  ["packages/providers/src/acp/policy.ts", "an ACP agent's read-only split uses the fork's shell for that agent", holds("shell: hardenAcpReadOnlyShell(),")],
  ["packages/providers/src/opencode/policy.ts", "OpenCode's shell isn't known, so the read-only split counts cmd's quoting too", holds('readOnlyCommandDenial(command, { allowChecks: !this.readOnly, shell: "any" })')],
  // --- read-only sessions: more gh api forms that send something other than a GET are refused (packages/providers/src/policy/harden-read-only-gh.ts), and an ACP or OpenCode read-only session asks about an allowed command's risk as Auto does (packages/providers/src/harden/read-only-ask.ts); tests in packages/providers/test/harden-read-only-gh.test.ts and harden-read-only-ask.test.ts
  ["packages/providers/src/policy/harden-read-only-gh.ts", "gh api's glued, clustered and repeated forms, read as gh reads them, and the command gh's own parser would run", "hardenGhApiDenial", "hardenGhCommandDenial"],
  ["packages/providers/src/policy/read-only-tools.ts", "upstream's gh api rule is followed by the fork's, and a command gh would read differently is refused first", holds("return hardenGhApiDenial(args);"), holds("const forked = hardenGhCommandDenial(args, group);")],
  // --- what takes a whole GitHub repository away asks at every level, other deletes on GitHub at Auto (docs/harden/UPSTREAM-DEVIATIONS.md row 21; tests in packages/providers/test/harden-gh-destructive.test.ts)
  ["packages/providers/src/harden/gh-destructive.ts", "gh repo delete/archive and a gh api DELETE, PATCH or PUT of a repository itself ask at every level; gh release delete/delete-asset and a DELETE below a repository ask at Auto", "ghDestructiveCommand", "ghDeleteCommand", "always: true"],
  ["packages/providers/src/policy/risk.ts", "the whole command is searched for a gh call that takes a repository with the other every-level checks, and each command for one that deletes in it", holds('import { ghDeleteCommand, ghDestructiveCommand } from "../harden/gh-destructive";'), holds("firstInList(list, ctx, 0, ghDestructiveCommand);"), holds("found.push(ghDeleteCommand(cmd) ?? SAFE);")],
  ["packages/providers/src/harden/read-only-ask.ts", "a risky verdict asks, as at Auto; a read-only approval offers and records no session-wide grant", "hardenReadOnlyShellAsk", "hardenReadOnlyScope", "hardenRemembers"],
  ["packages/providers/src/harden/acp-permission.ts", "an ACP policy denial carries the policy reason on the permission answer", "hardenPolicyReject", "hardenPolicyDenial", "policyDenialFollowUp"],
  ["packages/providers/src/acp/approvals.ts", "an ACP policy denial answers with the reject option and the policy reason", holds("return hardenPolicyReject(req.options, select, decision.message);"), holds("deps.onPolicyDeny?.(decision.message);")],
  ["packages/providers/src/acp/session.ts", "a Cursor policy denial is followed by a prompt that carries the policy reason", holds("policyDenialFollowUp(reasons)"), holds("this.policyDenials.push(reason);"), holds("this.config.spec.followUpPolicyDenial")],
  ["packages/providers/src/cursor/adapter.ts", "Cursor maps a policy reject to User rejected, so a denial is followed by a prompt that carries the reason", holds("followUpPolicyDenial: true")],
  ["packages/providers/src/acp/approvals.ts", "an ACP approval asked while read-only offers no allow_session, and a grant is recorded only where it was offered", holds("deps.policy.isReadOnly,"), holds("if (hardenRemembers(item, response.decision)) deps.policy.allowForSession(call);")],
  ["packages/providers/src/opencode/approvals.ts", "an OpenCode approval asked while read-only offers no allow_session, and a grant is recorded only where it was offered", holds("const item = hardenReadOnlyScope(approvalItem(call, decision, deps.cwd), deps.policy.isReadOnly);"), holds("if (hardenRemembers(item, response.decision)) deps.policy.allowForSession(call);")],
  ["packages/providers/src/acp/policy.ts", "an ACP read-only session asks about an allowed command's risk", holds("if (this.isReadOnly) return hardenReadOnlyShellAsk(risk) ?? ALLOW;")],
  ["packages/providers/src/opencode/policy.ts", "an OpenCode read-only session asks about an allowed command's risk", holds("return hardenReadOnlyShellAsk(risk) ?? ALLOW;")],
  // --- a wildcard class a regular expression can't hold (a range written backwards) is read as any one character, not as a pattern that reaches everything (packages/providers/src/harden/wildcard-classes.ts; tests in packages/providers/test/harden-wildcard-classes.test.ts)
  ["packages/providers/src/harden/wildcard-classes.ts", "the class body that stands for any one character", "wildcardClassBody"],
  ["packages/providers/src/harden/wildcard-classes.ts", "a class that also matches one character outside the Basic Multilingual Plane", "orOutsideBmp"],
  ["packages/providers/src/policy/wildcard.ts", "a wildcard's class goes through the fork's reading of classes a regular expression can't hold", holds('import { orOutsideBmp, outsideBmp, wildcardClassBody } from "../harden/wildcard-classes";'), holds('out.push({ kind: "class", body: wildcardClassBody(body) });')],
  ["packages/providers/src/policy/wildcard.ts", "a class and a `?` also match one character outside the Basic Multilingual Plane (a surrogate pair), in the pattern and in the automaton", holds('return orOutsideBmp("[^/]");'), holds("return orOutsideBmp(`[$"), holds("t.body}]`);"), holds("if (outsideBmp(ch) || classes.get(s / 2)?.test(ch)) next.add(s + 2);")],
  ["packages/providers/src/policy/workdir.ts", "a line too long or too involved to read is not known to only read", holds("(line) => line.length <= MAX_COMMAND_CHARS && readsOnly("), holds("return bounded(")],
  ["packages/providers/src/policy/paths.ts", "a brace expansion in a cd is found without reading on to a far closing brace", holds("\\{[^{}]*\\}/.test(raw)")],
  // --- the app's home compared as the file system compares paths (packages/providers/src/harden/file-system-names.ts, moved-folders.ts; tests in packages/providers/test/harden-file-system-names.test.ts)
  ["packages/providers/src/policy/paths.ts", "path comparisons fold in the reading made in folded form", holds('import { comparedName } from "../harden/name-fold";'), holds("comparedName(isWin(ctx) ? p.resolve(s).toLowerCase() : p.resolve(s), ctx);")],
  ["packages/providers/src/policy/codeden-home.ts", "a path is also read in folded form and by where it leads on disk before the home's checks, and a pattern is resolved in folded form in that reading; a moved folder read on disk only is not read again as written (the reading as written from the command's own folder covers it)", holds("if (asTheFileSystemNames(target, ctx, touchesCodedenCredentials)) return true;"), holds("if (asTheFileSystemNames(target, ctx, touchesCodedenHome)) return true;"), holds("const abs = comparedName(resolveAgainst(target, ctx), ctx);"), holds("touchesCodedenCredentials)) return true;\n  if (readOnDiskOnly(ctx)) return false;"), holds("touchesCodedenHome)) return true;\n  if (readOnDiskOnly(ctx)) return false;")],
  ["packages/providers/src/policy/codeden-search.ts", "a search's roots are also compared with the home in folded form", holds("const folded = inFoldedForm(ctx, (as) => walkReaches(walk, as));"), holds("const folded = inFoldedForm(ctx, (as) => walkReachesHome(walk, as));")],
  ["packages/providers/src/policy/codeden-command.ts", "a command is also read from each folder it moves to: `env -C`, `sudo -D`, and the folder options of tar (gtar, bsdtar), git, uv, pnpm, npm, yarn, make (gmake), go, jar, ninja, bun, cpio, just and parallel (`moved-folders.ts` `MOVERS`)", holds("return codedenHere(cmd, ctx, feeds) ?? fromMovedFolders(cmd, ctx, feeds, codedenCommand);")],
  ["packages/providers/src/policy/inline-code.ts", "string literals, backtick commands and the two `open` checks are read in one pass (not by a pattern that starts over from every quote or every `open`)", holds("quotedSpans(read, QUOTES)"), holds("quotedSpans(code, QUOTES)"), holds('quotedSpans(code, "`", false)'), lacks("matchAll(LITERAL)"), holds("if (!WRITES.test(code) && !opensToWrite(code)) return [];"), lacks("open\\s*\\([^)]*,")],
  // --- text the approval check took for paths in commands that stay in the worktree (#223; docs/harden/UPSTREAM-DEVIATIONS.md row 14; tests in packages/providers/test/harden-worktree-false-asks.test.ts)
  ["packages/providers/src/harden/comment-literals.ts", "an inline script's string that opens a code comment is text, not a path", "hardenIsCommentText"],
  ["packages/providers/src/policy/inline-code.ts", "an inline script's comment text is left out of the paths it reads", holds('import { hardenIsCommentText } from "../harden/comment-literals";'), holds("if (path && !NOT_A_FILE.test(path) && !hardenIsCommentText(path)) out.push(path);")],
  ["packages/providers/src/harden/name-parts.ts", "a part of a write target that gives one file name (a quoted `$(basename …)`, or a variable cut after its last slash with `##*/`) is read as a plain name", "hardenWithoutNameParts"],
  ["packages/providers/src/policy/variables.ts", "a write target is only unknown when something other than a one-name part holds a variable or substitution", holds('import { hardenWithoutNameParts } from "../harden/name-parts";'), holds("const known = hardenWithoutNameParts(target, ctx).slice(here);"), holds("(here === 0 && namesCurrentFolder(target)) || holdsVariable(known) || holdsSubstitution(known);")],
  ["packages/providers/src/policy/variables.ts", "a command line that names where the shell is gets upstream's reading (kept as written) beside the fork's (written as `.`), so a path built from it is also read where it leads (docs/harden/UPSTREAM-DEVIATIONS.md row 23)", holds("if (seen.here) readings.push(read({ keepHere: true }));"), holds("return how.keepHere ? ref : hereFor(rest);")],
  ["packages/providers/src/policy/variables.ts", "a command line that sets a variable the path rules know, or repeats a command for several values, is also read with the other possibilities; a mktemp template, a braced variable and a temp default are matched in one pass", "variableReadings", holds("if (seen.ambient) readings.push(read({ keepAmbient: true }));"), holds("if (seen.ambient || seen.spread) readings.push(read({ every: true }));"), holds("if (how.keepAmbient) return;"), holds("for (const copy of how.every && copies.length > 1 ? copies : [copies[0] ?? cmd]) {"), holds("if (how.every) table.set(name, null);"), holds("if (moves) return EITHER;"), holds("for (const word of (cmd as Marked).unsure ?? []) {"), ambientNames, holds("/X{3}/i.test(template)"), lacks("X{3,}[\\w.-]*"), lacks("\\{[^}]+\\}"), holds(":?-[^{}]*\\}/g")],
  // --- upstream #696's guards every level asks about (tests in packages/providers/test/unrestricted-level.test.ts and harden-every-level-guards.test.ts)
  ["packages/providers/src/policy/codeden-home.ts", "a change outside the worktree in a folder holding CodeDen's home, the user's home or an agent CLI's login asks at every level", "outsideGuards", holds("if (ctx.codedenHome && isInside(ctx.codedenHome, fixed, ctx)) return { codeden: true };"), holds("const home = homeOf(ctx);")],
  // --- how much a change outside the worktree asks, and a place only known when the command runs (docs/harden/UPSTREAM-DEVIATIONS.md rows 17, 22 and 24); packages/providers/test/harden-run-time-paths.test.ts runs it
  ["packages/providers/src/harden/outside-verdict.ts", "a sign-in is refused, what every level guards asks at every level, a system temp folder asks at Auto; a delete only known when it runs asks at Full when the command names an outside path, and a move is judged by its source too", "outsideVerdict", "runTimeChange", "runTimeDelete", "movedAway", "namesOutside", "changesLogin", "outsideGuards", "inSystemTemp"],
  ["packages/providers/src/harden/named-outside.ts", "the paths outside the session's folders that a command's text names", "outsideNamedIn"],
  ["packages/providers/src/harden/message-words.ts", "the words of a git or gh command that are message text", "withoutMessages"],
  ["packages/providers/src/harden/script-text.ts", "whether an inline script uses a path only as text", "scriptTextUse"],
  ["packages/providers/src/harden/file-system-names.ts", "where a path leads on disk", "whereItLeads"],
  ["packages/providers/src/harden/run-time-paths.ts", "a place only known when the command runs asks at every level when the command points at a guarded place", "namesGuardedPlace", "withGuardedPlaces", "outsideNamedIn", "runTimeRisk", "always: true", "oldpwd", "userconfig", "split-path"],
  ["packages/providers/src/harden/login-files.ts", "the sign-ins an agent may not change, the folders that hold them, and what sets one up", "changesLogin", "isProjectFile", "holdsUserLogin", "setUpOrRefused", "filteredSearch"],
  ["packages/providers/src/harden/system-temp.ts", "the system temp folders beside the session's own, by where a path leads", "inSystemTemp", "isSystemTempRoot", "whereItLeads"],
  ["packages/providers/src/harden/sed-files.ts", "the files `sed -i` changes, in BSD's form and GNU's, and those its script writes", "sedWrites"],
  ["packages/providers/src/policy/provider-logins.ts", "a verdict on an agent CLI's login is refused, not asked about", holds("return isProjectFile(target, ctx) ? ask : { ...ask, login: true };")],
  ["packages/providers/src/policy/variables.ts", "a change to a place only known when the command runs is weighed by the fork's rule (`runTimeRisk`)", holds("return runTimeRisk(reason, ctx);")],
  ["packages/providers/src/policy/targets.ts", "a write outside the worktree is read for what every level guards (`outsideVerdict`)", holds("return outsideVerdict(target, `Writes ")],
  ["packages/providers/src/policy/deletes.ts", "a delete outside the worktree is read for what every level guards, and every target of one is weighed (`outsideVerdict`, `runTimeDelete`), and so is a folder that holds a sign-in", holds("return runTimeDelete(target, reason, ctx, () => deletesIn(target, what, ctx));"), holds("if (holdsUserLogin(target, ctx)) return deletedLogin(reason);"), holds("const at = filteredSearch(bin, args, ctx);"), holds("return outsideVerdict(target, reason, ctx);"), holds("return mostSevere(found);"), lacks('risky("outside_worktree", `Deletes')],
  ["packages/providers/src/policy/workdir.ts", "a command run outside the worktree is read for what every level guards, and input typed into a running terminal for whether it points at such a place", holds("return outsideVerdict(dir, `Runs in "), holds("withGuardedPlaces(commands, ctx),"), holds("return unresolvedRisk(\n      \"Runs in a folder only known when it runs")],
  ["packages/providers/src/policy/risk.ts", "the command is read for whether it points at a guarded place, and a write to a path only known when it runs is weighed by that and by what is written before the variable", holds("...withGuardedPlaces([command], given),"), holds("return runTimeChange(target, `Writes "), holds("? [writes(dest, ctx)]"), holds("setUpOrRefused(bin, judge(target, where),"), holds("found.push(movedAway(bin, copySources(bin, args, copies.words, ctx), ctx));"), holds("const named = withoutMessages(bin, args);"), holds("if (dotnet.unknown) found.push(unresolvedRisk(`Writes "), lacks('risky("outside_worktree", `Writes ')],
  ["packages/providers/src/policy/write-tools.ts", "sed's files are read by the fork (`sedWrites`), and every file `tee` names is judged", holds('if (bin === "sed") return sedWrites(args);'), holds('if (bin === "tee") return operands(args);')],
  ["packages/providers/src/harden/streams.ts", "the standard streams and sinks, where output writes no file", "outputsToStream", "isStream"],
  ["packages/providers/src/policy/command-words.ts", "`/dev/fd/1` and `/dev/fd/2` are standard streams too", holds("fd\\/[12]")],
  ["packages/providers/src/policy/risk.ts", "output to a standard stream is no write", holds("if (outputsToStream(bin, target)) return SAFE;")],
  ["packages/providers/src/policy/copies.ts", "a copy into a system temp folder is judged by the names it writes there", holds("isTempRoot(dest, ctx) || isSystemTempRoot(dest, ctx)")],
  ["packages/providers/src/policy/copies.ts", "a cp or mv option cluster is not read past `S`, which takes a value (the next word, when it stands alone)", holds("/^-[a-su-zA-RT-Z]*t(.*)$/s"), holds('if (/^-[a-su-zA-RT-Z]*S$/.test(arg) || arg === "--suffix") {')],
  ["packages/providers/src/policy/shell-readings.ts", "a POSIX script holding `$'` is read both ways on every platform, each reading is made for every way its variables may be followed, and the text read is counted", holds('(win && escapes) || ansiC ? ["posix", "keep"] : ["posix"]'), holds("variableReadings(() => groupInputs(parseShell(src, dialect, mode)), scope)"), holds("spend(src.length * modes.length);")],
  ["packages/providers/src/policy/locations.ts", "cmd's `cd /d` is a switch only where cmd may be the shell, and a shell that isn't known is followed both ways", holds("if (cmdSwitch && i === 0"), holds('isWin(ctx) && shell !== "posix" && shell !== "powershell"'), holds("return refused ? [moved, ctx] : [moved];")],
  ["apps/server/src/services/factory/hold.ts", "the project manager releases only a hold it placed itself, and holding an issue a person holds doesn't make the hold its own", holds('if (by === "pm" && labelled && !own) {'), holds('if (by === "pm" && issue.labels.includes(FACTORY_HOLD_LABEL) && !own) {'), holds('const own = held.some((h) => h.issueNumber === issue.number && h.by === "pm");'), holds('const own = loop.holds.some((h) => h.issueNumber === issue.number && h.by === "pm");')],
  ["apps/server/src/mcp/tools/pm/github.ts", "the project manager's triage tool neither puts nor takes the hold label", holds("if (named.some((label) => label.trim().toLowerCase() === FACTORY_HOLD_LABEL)) {")],
  ["apps/server/src/services/updates/installer.ts", "the update install keeps a person's npm settings that only restrict versions and sources (and not `ignore_scripts`, which would leave native modules unbuilt)", holds('"min_release_age",'), holds('"before",'), holds('"allow_git",'), lacks('"ignore_scripts",')],
  // --- cloud sandboxes (docs/codeharden-cloud-sandboxes.md §2): the fork's backends beside upstream's, one line each; apps/server/test/harden-sandboxes.test.ts runs them
  ["packages/contracts/src/execution.ts", "projects may run on the fork's cloud backends, and a sandbox's reference is Docker's or the fork's", /z\.enum\(\[\s*"local",\s*"docker",[^\]]*\.\.\.HARDEN_SANDBOX_BACKEND_IDS,?\s*\]\)/, holds('SandboxRef = z.discriminatedUnion("backend", [DockerSandboxRef, HardenSandboxRef])')],
  ["packages/contracts/src/runners.ts", "runner records and the runner's `--backend` accept the fork's cloud backends", holds("...HARDEN_SANDBOX_BACKEND_IDS,")],
  ["packages/contracts/src/index.ts", "exports the cloud sandbox contracts", /export \* from "\.\/harden-sandboxes"/, /export \* from "\.\/harden-sandboxes-status"/, /export \* from "\.\/harden-sandboxes-settings"/, /export \* from "\.\/harden-sandboxes-api"/],
  ["apps/server/src/db/schema-core.ts", "a project's stored backend is typed as the widened enum (a type only: no migration)", holds(".$type<ProjectExecutionBackend>()")],
  ["apps/server/src/server.ts", "upstream's SandboxService is built through the fork's wrapper, which adds the cloud backends with their settings and the keychain", holds("const sandboxes = hardenSandboxes({"), holds("hardenHome: paths.home,"), holds("hardenSecrets: secrets,")],
  ["apps/server/tsconfig.json", "type-checks the local trial of cloud sandboxes with the server (`pnpm typecheck`)", holds('"../../scripts/harden/try-sandboxes"')],
  ["package.json", "the local trial of cloud sandboxes with fake services only (scripts/harden/try-sandboxes/; docs/sandboxes.md, \"Try it on this computer\")", holds('"harden:try-sandboxes": "node scripts/harden/try-sandboxes/run.mjs",')],
  // --- Settings › Sandboxes (docs/codeharden-cloud-sandboxes.md §7); apps/server/test/harden-sandboxes-settings.test.ts and -live.test.ts run them
  ["packages/contracts/src/api.ts", "the keychain can keep the cloud backends' credentials", holds("...HARDEN_SANDBOX_SECRET_KEYS,")],
  ["apps/server/src/routes/system.ts", "upstream's secrets routes neither set, remove nor list a cloud backend's credential (only the Sandboxes page's routes, on this computer, do)", holds("if (!key.success || isHardenSandboxSecretKey(key.data)) {"), holds(".filter((key) => !isHardenSandboxSecretKey(key))")],
  ["apps/server/src/routes/api.ts", "the Sandboxes page's routes", holds('.route("/harden/sandboxes", hardenSandboxRoutes(s))')],
  // Two spaces in today's flat list, six in the groups of upstream 0.15 (#247); after that sync, only six.
  ["apps/web/src/routes/settings.tsx", "the Sandboxes page in the app's settings (its code loads on demand)", /^(?: {2}| {6})hardenSandboxesSection,$/m],
  ["apps/web/src/lib/api/client.ts", "the web client has the Sandboxes page's calls", holds("readonly hardenSandboxes: HardenSandboxesApi;")],
  ["apps/web/src/lib/api/http-client.ts", "the web client's Sandboxes page calls", holds("hardenSandboxes: httpHardenSandboxesApi(http),")],
  ["apps/web/src/lib/api/mock/index.ts", "the mock client's Sandboxes page (and the sandbox notes of its sandboxed session)", holds("hardenSandboxes: mockHardenSandboxesApi(world),")],
  ["packages/contracts/test/execution.test.ts", "upstream's pin of the project backends names the fork's too", holds("...HARDEN_SANDBOX_BACKEND_IDS,")],
  ["packages/contracts/test/runners.test.ts", "upstream's pin of the runner backends names the fork's too", holds("...HARDEN_SANDBOX_BACKEND_IDS,")],
  // --- the "Runs on" picker (docs/codeharden-cloud-sandboxes.md §8); apps/server/test/harden-sandboxes-placement.test.ts and apps/web/test/harden-runs-on.test.tsx run them
  ["packages/contracts/src/index.ts", "exports the picker's contracts", /export \* from "\.\/harden-sandboxes-placement"/, /export \* from "\.\/harden-sandboxes-start"/],
  ["packages/contracts/src/api.ts", "a session's start may name where it runs (`hardenPlacement`)", holds("...HARDEN_START_SESSION_FIELDS,")],
  ["apps/server/src/services/sessions/session-service.ts", "a start's `hardenPlacement` is checked on the server, the session is built for the place it chose, and the choice is kept for it", holds("const placed = await hardenStartPlacement(this.deps.sandboxes, req, project);"), holds("const session = this.buildSession(req, placed.project, { purpose, workKey, scope, queued });"), holds("placed.keep(session.id);")],
  ["apps/web/src/components/composer/draft-options.tsx", "the New session draft's picker of where it runs", holds("<RunsOnDraftPicker projectId={projectId} provider={provider.id} />")],
  ["apps/web/src/components/composer/session-options.tsx", "a session's picker of where it runs (locked for the orchestrator and PMs)", holds("<RunsOnSessionPicker session={session} />")],
  ["apps/web/src/components/thread/thread-header.tsx", "the session header's chip for a session in a sandbox", holds('<SandboxChip session={session} className="hidden @[40rem]:inline-flex" />')],
  ["apps/web/src/lib/new-session.ts", "a draft's start request carries the place the picker shows", holds("...hardenPlacementRequest(projectId),")],
  ["apps/web/src/components/project/use-start-draft.ts", "a draft that started its session forgets its place, so the next draft starts at the default", holds("resetPlacementDraft(projectId);")],
  // --- lifecycle, live stats and the compute ledger (docs/codeharden-cloud-sandboxes.md §10); apps/server/test/harden-sandboxes-lifecycle.test.ts, -spend.test.ts and -ledger.test.ts, apps/runner/test/harden-stats.test.ts and apps/web/test/harden-sandboxes-cost.test.tsx run them
  ["packages/contracts/src/index.ts", "exports the compute ledger's and the live stats' contracts", /export \* from "\.\/harden-sandboxes-usage"/, /export \* from "\.\/harden-sandboxes-stats"/],
  ["packages/contracts/src/runner/commands.ts", "the runner's `harden.stats` command and its result", holds("...HardenRunnerCommands,"), holds("...HardenRunnerCommandResults,")],
  ["apps/runner/src/commands.ts", "the runner answers `harden.stats` from its cgroup, /proc and disk", holds('case "harden.stats":'), holds("return readHardenStats(core.home);")],
  // --- dev previews in sandboxes (docs/dev-preview.md "In a sandbox", design §10.4); apps/runner/test/harden-preview.test.ts, apps/server/test/harden-preview-sandbox.test.ts, -cloud.test.ts and -docker.test.ts, and apps/web/test/harden-preview-sandbox.test.tsx run them
  ["packages/contracts/src/index.ts", "exports the contracts of a dev preview in a sandbox", /export \* from "\.\/harden-preview"/],
  ["packages/providers/src/index.ts", "exports the dev preview's shared engine (the process-family rule, the prepare-then-start preview) for the server and the sandbox runner", holds('export * from "./harden/dev-preview";')],
  ["apps/runner/src/commands.ts", "the runner runs a session's dev preview in its sandbox (`harden.preview.*`)", holds('case "harden.preview.start":'), holds('case "harden.preview.status":'), holds('case "harden.preview.stop":'), holds("return executeHardenPreview(core, command);")],
  ["apps/runner/src/runner.ts", "the runner's close ends every dev preview it runs", holds("await closeHardenPreviews(core);")],
  ["packages/contracts/src/index.ts", "exports the contracts of verification's local test jobs (`harden.verify.*`)", holds('export * from "./harden-verification-local";')],
  ["packages/providers/src/index.ts", "exports verification's local test job engine for the server and the sandbox runner", holds('export * from "./harden/verify-tests";')],
  ["apps/runner/src/commands.ts", "the runner runs verification's local test job in the review session's sandbox (`harden.verify.*`)", holds('case "harden.verify.start":'), holds('case "harden.verify.status":'), holds('case "harden.verify.stop":'), holds("return executeHardenVerify(core, command);")],
  ["apps/runner/src/index.ts", "the test seam of the runner's dev previews (scripted processes over a runner home) and its lease sweep", holds('export { hardenPreviewSeam, sweepHardenPreviews } from "./harden/preview";')],
  ["apps/web/src/lib/api/mock/index.ts", "the mock app's sandboxed session runs its dev preview in its sandbox", holds("sessionId === MOCK_SANDBOXED_SESSION ? { label: \"Scripted sandboxes\" } : null,")],
  ["apps/server/src/server.ts", "the cloud sandboxes' lifecycle (idle stop, run caps, the sweep, the compute ledger's booking) starts and stops with the server", holds("const hardenLifecycle = startHardenSandboxLifecycle({"), holds("viewers: (sessionId) => browserBridge.viewerCount(sessionId),"), holds("hardenLifecycle.stop();")],
  ["apps/server/src/services/sessions/session-service.ts", "a start past a backend's concurrency cap waits in `queued`, and a message wakes a stopped sandbox (refused at the spending cap, even on a running one)", holds("const queued = queuedBehind.length > 0 || placed.queued;"), holds('const waking = hardenWake(this.deps.sandboxes, id, "turn");'), holds("if (waking) await waking;")],
  ["apps/server/src/services/sessions/session-service.ts", "an answer wakes a sandbox stopped while it waited on the person (its request ended with the stop; a question's answer is carried into the resume), refused with the reason at the spending cap", holds("if (await hardenAnswerWake(this.deps.sandboxes, id, req, by)) return;")],
  ["apps/server/src/services/sessions/recovery.ts", "a turn cut off by a stop to save cost continues with the answer the person gave its question meanwhile, so the agent doesn't ask again", holds("const message = hardenContinueMessage(this.deps.repo, session.id) ?? RESTART_CONTINUE_MESSAGE;")],
  ["apps/server/src/services/sessions/session-service.ts", "a queued message stays queued while its sandbox is at the spending cap (no new turn starts there)", holds("if (hardenTurnHeld(this.deps.sandboxes, id)) return;")],
  ["apps/server/src/services/sessions/lifecycle.ts", "a queued session that would run in a cloud sandbox starts only under its backend's concurrency cap", holds("if (blockers.length === 0 && hardenMayStart(this.deps.db, session)) {")],
  ["apps/server/src/realtime/terminals.ts", "a new terminal wakes a stopped sandbox, and typing in a terminal counts as activity for its sandbox", holds("await hardenTerminalOpened(this.deps.runners, query.sessionId, ptyId);"), holds('if (msg.type === "input") hardenTerminalInput(this.deps.runners, ptyId);')],
  ["apps/server/src/routes/api.ts", "a session panel of a stopped cloud sandbox (a file's content, git, the diff, the browser) answers 409 `sandbox_stopped` instead of a runner error", holds('.use("/sessions/:id/*", hardenStoppedSandboxGuard(s))')],
  ["apps/server/src/routes/session-files.ts", "the files panel wakes a stopped sandbox", holds('await hardenWake(s.sandboxes, c.req.param("id"));')],
  ["apps/server/src/realtime/browser-routes.ts", "the browser panel's socket of a stopped or kept cloud sandbox says why instead of the runner's connection error, and starts no viewer", holds("hardenBrowserViewer(services, query.data.sessionId, () => bridge.handlers(query.data)),")],
  ["apps/server/src/services/usage/usage-service.ts", "budgets and factory limits count sandbox compute with tokens", holds("hardenComputeUsd(this.opts.db, { fromDay: start, projectId: b.projectId });"), holds("usd: t.costUsd + hardenComputeUsd(this.opts.db, { fromDay: day, projectId, sessionIds }),")],
  ["apps/web/src/routes/reports/index.tsx", "the Usage page's compute section", holds("<HardenComputeSection query={query} />")],
  // --- provider sign-in, the push rule and install scripts in sandboxes (design §9.2, §9.5, §9.6, phase C6); apps/server/test/harden-sandbox-sign-in*.test.ts, -push-rule.test.ts, apps/runner/test/harden-sandbox.test.ts and apps/web/test/harden-sign-in.test.tsx run them
  ["packages/contracts/src/index.ts", "exports the contracts of provider sign-in for sandboxes and the default branch's protection", /export \* from "\.\/harden-sandboxes-sign-in"/, /export \* from "\.\/harden-sandboxes-protection"/],
  ["packages/providers/src/index.ts", "exports the scripted provider that needs a key (development and tests)", holds('export * from "./harden/fake-keyed";')],
  // --- OpenCode's OpenAI-compatible endpoint in sandboxes (design §9.2, "OpenCode's own endpoint"); packages/contracts/test/harden-sandboxes-endpoint.test.ts, apps/server/test/harden-sandbox-endpoint.test.ts and apps/runner/test/harden-endpoint.test.ts run them
  ["packages/contracts/src/index.ts", "exports the contracts of OpenCode's own endpoint in sandboxes", holds('export * from "./harden-sandboxes-endpoint";')],
  ["packages/providers/src/index.ts", "exports the sign-in test's check that OpenCode resolves its endpoint from the config a sandbox's runner holds", holds('export * from "./opencode/harden-endpoint-check";')],
  ["apps/server/src/runner/client.ts", "a sandbox runner's sign-in goes first after every handshake, and every push to one passes the push rule; a command the fork carries (a push, a brokered git credential at the provider's proxy, C8) returns its result", holds("harden?: HardenRunnerHooks;"), holds("const held = this.opts.harden?.command(command as RunnerCommand, this, timeoutMs);"), holds("if (held) return (await held) as RunnerCommandResult<N>;"), holds("const hardenFirst = this.opts.harden?.handshake(this);"), holds("const configured = hardenFirst ? hardenFirst.then(configure) : configure();")],
  ["apps/server/src/runner/hub.ts", "every runner but the home runner gets the fork's hooks, from the server's own record", holds("harden: hardenRunnerHooks(this, record),")],
  ["apps/server/src/server.ts", "the push rule knows where a test's git broker clones from", holds("cloneUrl: opts.gitBroker?.cloneUrl,")],
  ["apps/runner/src/runner.ts", "the runner keeps its sandbox state (credentials in memory, the sandbox user's home)", holds("export interface StartRunnerOptions extends HardenRunnerOptions {"), holds("registerHardenSandbox(core, opts);")],
  ["apps/runner/src/commands.ts", "the runner's sandbox commands (the isolated push among them), and the setup failure's install-scripts hint", holds('case "harden.credentials":'), holds('case "harden.git.inspect":'), holds('case "harden.git.push":'), holds("return executeHardenSandbox(core, command);"), holds("return hardenSetupHint(")],
  // --- review fixes 2 (F1, F10): a sandbox's push is fully named by the server; apps/runner/test/harden-push.test.ts and apps/server/test/harden-sandbox-push-rule.test.ts run them
  ["packages/contracts/src/index.ts", "exports the contract of a sandbox runner's isolated push", /export \* from "\.\/harden-sandboxes-push"/],
  ["apps/server/src/services/sessions/clone-workspace.ts", "a sandbox clone's branch is the one the server assigned, not the runner's report (a different report refuses its pushes)", holds("branch: hardenClonedBranch(session.id, branch, result.branch),")],
  ["apps/runner/src/session-host.ts", "a provider session gets its own provider's credential in its environment, nobody else", holds("agentSessionOptions(hardenSessionOptions(this, cmd.providerId, own)),")],
  ["apps/runner/src/main.ts", "a sandbox's runner process names its user's home for the install-script settings", holds("...hardenMainOptions(backend.data),")],
  ["apps/web/src/components/project/project-execution.tsx", "the project page says where a sandbox's sign-in comes from and shows the default branch's protection", holds("HARDEN_DOCKER_SIGN_IN_NOTE}"), holds('{project.kind === "github" && <ProjectProtection projectId={project.id} />}')],
  ["apps/server/test/sandbox-placement.test.ts", "upstream's case of a provider the container's runner decides names one the sign-in table doesn't know (a known one is decided at start)", holds('const id = await startSession("needs credentials", "unlisted-cli");')],
  // --- Vercel Sandbox and the restricted network (design §5, §9.3, phase C7); apps/server/test/harden-vercel-*.test.ts, apps/runner/test/harden-sandbox.test.ts and apps/web/test/harden-vercel.test.tsx run them
  ["packages/contracts/src/index.ts", "exports the restricted network's and Vercel Sandbox's contracts", /export \* from "\.\/harden-sandboxes-network"/, /export \* from "\.\/harden-sandboxes-vercel"/],
  ["packages/contracts/src/index.ts", "exports the contracts of credentials at the provider's proxy (C8)", /export \* from "\.\/harden-sandboxes-proxy"/],
  ["apps/runner/src/commands.ts", "the runner adds the restricted network's notice to its sessions' system prompt (`harden.network`)", holds('case "harden.network":')],
  ["apps/server/test/execution-api.test.ts", "upstream's list of backends on a server without the Fake provider names Vercel Sandbox too (listed, off until turned on)", holds('expect.objectContaining({ backend: "vercel-sandbox", available: false }),')],
  // --- public preview links behind the runner's token gate (design §10.4, phase C9); apps/runner/test/harden-gate.test.ts, apps/server/test/harden-public-link.test.ts, -vercel-ports.test.ts and apps/web/test/harden-public-link.test.tsx run them
  ["packages/contracts/src/index.ts", "exports the contracts of public preview links (C9)", /export \* from "\.\/harden-public-link"/],
  ["apps/runner/src/commands.ts", "the runner opens and closes a preview's token gate (`harden.gate.*`) beside its preview, and tells it its public origin", holds('case "harden.gate.open":'), holds('case "harden.gate.close":'), holds('case "harden.gate.origin":')],
  // --- "Continue on …": a running session handed over to another place (design §8.3 B, phase C10); apps/server/test/harden-handoff*.test.ts and apps/web/test/harden-handoff.test.tsx run them
  ["packages/contracts/src/index.ts", "exports the contracts of a session's handoff (C10)", /export \* from "\.\/harden-handoff"/],
  ["apps/runner/src/commands.ts", "the runner lists a handoff's uncommitted paths and commits exactly the confirmed ones (`harden.git.changes`, `harden.git.wip`)", holds('case "harden.git.changes":'), holds('case "harden.git.wip":')],
  ["apps/server/src/realtime/terminals.ts", "a read-only session (it continues elsewhere) gets no new terminal and no keystroke: an attached terminal's session is remembered for it", holds("hardenTerminalAttached(this.deps.runners, query.sessionId, query.ptyId);")],
  ["apps/server/src/routes/dev-preview.ts", "a read-only session (it continues elsewhere) starts no dev preview", holds('hardenAssertWritable(s.sandboxes, c.req.param("id"));')],
  // --- security holds after a sandbox's push (the fixes' review, F1); apps/server/test/harden-fixes-f1-hold.test.ts runs them
  ["packages/contracts/src/index.ts", "exports the contracts of a session's security hold (F1)", /export \* from "\.\/harden-security-hold"/],
  ["apps/server/src/mcp/registry.ts", "a session a security notice holds, or one being handed over, gets no MCP tool call (create_pull_request included)", holds("const hardenRefused = hardenMcpRefusal(this.services.sandboxes, caller.sessionId);"), holds("if (hardenRefused) return { text: hardenRefused, isError: true };")],
  // --- a sandbox's runner speaks only for what is still open in its session; apps/server/test/harden-ingest-guard.test.ts runs them. When upstream ships the same rules in ingest.ts and those tests still pass, take upstream's form and remove these two entries (the Fake's with them when upstream's Fake gives a resumed session ids of its own)
  ["apps/server/src/events/ingest.ts", "an untrusted runner's event that would change a turn or an item that finished is refused, inside the routing check's transaction", holds("return hardenFinishedHistoryRefusal(reader, sessionId, event);")],
  ["packages/providers/src/fake/session.ts", "a resumed Fake session counts its ids from a point of its own, so a woken sandbox's new turns never reuse the earlier turns' ids", holds("this.counter = fakeCounterStart(opts.resumeToken);")],
  // --- Prod preview (docs/codeharden-prod-preview.md); apps/server/test/harden-prod-preview-*.test.ts run them
  ["packages/contracts/src/index.ts", "exports Prod preview's contracts", /export \* from "\.\/harden-prod-preview"/],
  ["apps/server/src/routes/api.ts", "Prod preview's routes", holds('.route("/harden/prod-preview", hardenProdPreviewRoutes(s))')],
  ["apps/server/src/server.ts", "a server started as a prod preview keeps its secrets in memory, or reads the installed home's read-only", holds("const secrets = hardenPreviewSecrets(")],
  ["apps/server/src/server.ts", "a server started as a prod preview shuts down when the app that started it is gone", holds("hardenPreviewWatchdog(() => close({ stopRunner: true }));")],
  ["apps/server/src/server.ts", "the app's prod previews stop when it closes", holds("await stopHardenProdPreviews(services);")],
  ["apps/web/src/lib/api/client.ts", "the web client has Prod preview's calls", holds("readonly prodPreview: ProdPreviewApi;")],
  ["apps/web/src/lib/api/http-client.ts", "the web client's Prod preview calls", holds("prodPreview: httpProdPreviewApi(http),")],
  ["apps/web/src/lib/api/mock/index.ts", "the mock client's Prod preview (always off)", holds("prodPreview: mockProdPreviewApi(),")],
  ["apps/server/src/services/github/sync.ts", "a prod preview polls GitHub for a project only after a person turned its automatic work on there", holds("if (hardenPreviewHolds(project.id)) continue;")],
  ["packages/providers/src/policy/risk.ts", "inside a prod preview a command is also judged with the starting app's home guarded (it can only add asks)", holds("return withPreviewGuard(given, (ctx) => classifyBounded(command, ctx));")],
  ["packages/providers/src/policy/risk.ts", "inside a prod preview a file read, write or listing is also judged with the starting app's home guarded (the file tools through `../harden/file-judgements`, which calls the preview guard's)", holds('export { classifyFetch } from "./harden-preview-guard";')],
  ["packages/providers/src/harden/file-judgements.ts", "the bounded file tools judge with the preview guard's readings, so inside a prod preview the starting app's home is guarded too", holds('} from "../policy/harden-preview-guard";')],
  ["packages/providers/src/claude/tools.ts", "inside a prod preview Claude's search tool is also judged with the starting app's home guarded", holds('import { searchReaches, searchReachesHome } from "../policy/harden-preview-guard";')],
  ["packages/contracts/src/provider.ts", "the fork's provider capabilities (`hardenClassifiesEveryCall`)", holds("...HARDEN_PROVIDER_CAPABILITIES,")],
  ["packages/providers/src/adapter.ts", "the runner reports the capabilities an adapter declares on its class", holds("capabilities: { ...adapter.capabilities(), ...hardenCapabilities(adapter) },")],
  ["packages/providers/src/claude/adapter.ts", "Claude's adapter puts every tool call to the approval classifier, so it may run in a prod preview", holds("readonly hardenClassifiesEveryCall = true;")],
  ["packages/providers/src/fake/adapter.ts", "the Fake provider runs nothing on the computer, so it may run in a prod preview", holds("readonly hardenClassifiesEveryCall = true;")],
  ["apps/server/src/services/sessions/session-service.ts", "a prod preview starts sessions only on a provider whose every call goes through the approval check", holds("hardenPreviewAssertProvider(this.provider(provider));")],
  ["apps/server/src/services/sessions/handoff.ts", "a prod preview moves a session only to such a provider", holds("hardenPreviewAssertProvider(target);")],
  ["apps/server/src/services/sessions/review.ts", "a prod preview reviews only on such a provider", holds("hardenPreviewAssertProvider(target);")],
  ["apps/server/src/services/orchestration/orchestration-service.ts", "in a prod preview message_pm to a held project needs a turn a person led", holds("hardenPreviewAssertOrchestration(projectId, this.loops.humanLed(origin));")],
  ["apps/server/src/services/orchestration/orchestration-service.ts", "in a prod preview ask_pm to a held project needs a turn a person led", holds("hardenPreviewAssertOrchestration(projectId, this.loops.humanLed(opts.origin));")],
  // --- worktree cleanup kept stricter than upstream's (docs/harden/UPSTREAM-DEVIATIONS.md); apps/server/test/harden-worktree-guard.test.ts runs them
  ["apps/server/src/settings-store.ts", "an upgrade keeps the user's worktree cleanup settings: the fork's step runs before the file is loaded", holds("hardenKeepWorktreeSettings(file);")],
  ["apps/server/src/services/sessions/worktree-cleanup.ts", "the automatic sweep keeps the worktree of a session whose pull request is open", holds("if (hardenKeepsWorktree(session)) return false;")],
  // --- the usage report's CSV export (docs/harden/UPSTREAM-DEVIATIONS.md); apps/server/test/harden-csv-formula.test.ts runs it
  ["apps/server/src/services/usage/report.ts", "the usage CSV export writes a text cell that starts like a spreadsheet formula as text (`hardenCsvCell`, harden/csv-formula.ts)", holds('import { hardenCsvCell } from "../../harden/csv-formula";'), holds(".map((v) => csvCell(hardenCsvCell(v)))")],
  // --- link text and folder names read in one pass (docs/harden/UPSTREAM-DEVIATIONS.md rows 29 and 30); apps/server/test/harden-transcript-markdown.test.ts, harden-folder-key.test.ts and apps/runner/test/harden-path-form.test.ts run it
  ["apps/server/src/services/sessions/transcript-markdown.ts", "an exported issue's or pull request's title is plain text inside its link (`linkText`)", holds('.replace(/[\\\\`[\\]]/g, "\\\\$&")'), holds('.replace(/</g, "&lt;");')],
  ["apps/server/src/services/sessions/repo.ts", "a folder's trailing slashes are read in one pass (`folderKey`)", holds(String.raw`.replace(/(?<!\/)\/+$/, "")`)],
  // Upstream 0.15 (#247) moves `norm` to packages/providers/src/processes/rows.ts. So: the pattern is here, or `norm` is not. After that sync, this row goes.
  ["apps/runner/src/process/inside.ts", "a process path's trailing slashes are read in one pass (`norm`)", /\.replace\(\/\(\?<!\\\/\)\\\/\+\$\/, ""\)|^(?![\s\S]*function norm\()/],
  // --- long lines read in one pass (docs/harden/UPSTREAM-DEVIATIONS.md row 32); packages/contracts/test/harden-vision-lines.test.ts, apps/runner/test/harden-expand-env.test.ts and packages/providers/test/harden-opencode-subagent-summary.test.ts run it
  ["packages/contracts/src/vision.ts", "a vision file's headings, bullets and protected areas are read in one pass (`hardenHeadingText`, harden-vision-lines.ts)", holds("const heading = hardenHeadingText(raw);"), holds(String.raw`\s+(?!\s)(.*)$/`), holds(String.raw`/(?<!\s)\s+(?:[-:(]|—\s+)|,/`), holds("/(?<![.:;])[.:;]+$/")],
  ["apps/runner/src/mcp/resolve-spec.ts", "an MCP server's variables are looked for only up to the last closing brace (`expandEnvVars`)", holds('const end = value.lastIndexOf("}") + 1;'), holds("value.slice(0, end).replace(PLACEHOLDER, expand) + value.slice(end)")],
  ["packages/providers/src/opencode/items.ts", "a subagent's result is read in one pass (`subagentSummary`)", holds(String.raw`/(?<!\s)\s*<\/subagent>\s*$/i`)],
  // --- a session is woken when its checks finish (docs/harden/UPSTREAM-DEVIATIONS.md row 40); apps/server/test/harden-ci-wake.test.ts runs it
  ["apps/server/src/mcp/tools/index.ts", "agents and PMs can ask to hear when checks pass (`wake_on_checks`, harden/ci-wake-tool.ts)", holds('import { wakeOnChecks } from "../../harden/ci-wake-tool";'), holds("  wakeOnChecks,\n")],
  ["apps/server/src/services/sessions/repo.ts", "who asked to hear that checks passed is kept with the session (`hardenChecksAsked`, harden/ci-wake.ts)", holds("hardenChecksAsked?: ChecksAsked;")],
  ["apps/server/src/services/sessions/pr-feedback.ts", "verification's own status is never told as a CI failure (`hardenWithoutVerification`, harden/ci-checks.ts)", holds("const ci = hardenWithoutVerification(pr);"), holds('if (event.type === "pr.checks_failed" && ci.checks.state === "failure") {'), holds("const failed = failingChecks(ci);")],
  // --- what covers an element, read in one pass (docs/harden/UPSTREAM-DEVIATIONS.md row 36); apps/runner/test/harden-covering-element.test.ts runs it
  ["apps/runner/src/browser/failure.ts", "the element in a click's way is read in one pass (`coveringElement`, harden/covering-element.ts)", holds('import { COVERED, coveringElement } from "../harden/covering-element";'), holds("    COVERED,\n"), holds('clip(coveringElement(m[1] ?? "another element"))')],
  // --- inbox items with nothing left to ask (docs/harden/UPSTREAM-DEVIATIONS.md row 37); apps/server/test/harden-inbox-settle.test.ts and harden-cleanup-failure.test.ts run it
  ["apps/server/src/services/sessions/worktree-cleanup.ts", "a removal whose folder went without the runner's answer counts as removed, so its inbox item resolves", holds("if (repo.get(id).worktreeRemovedAt) {\n        this.clearFailure(id);")],
  // --- approvals wait for their answer (docs/harden/UPSTREAM-DEVIATIONS.md row 38); apps/server/test/harden-approval-wait.test.ts runs it
  ["apps/server/src/services/sessions/unwatched-approvals.ts", "an unwatched session's approval stays open while the session is alive (`HARDEN_UNWATCHED_APPROVAL_WAIT_MS`, harden/approval-wait.ts)", holds('import { HARDEN_UNWATCHED_APPROVAL_WAIT_MS } from "../../harden/approval-wait";'), holds("const waitMs = this.deps.waitMs ?? HARDEN_UNWATCHED_APPROVAL_WAIT_MS;"), holds("if (waitMs === null) return;")],
  ["apps/server/src/services/sessions/session-service.ts", "an answer whose request is gone goes to the agent as a message (`hardenLateAnswer`, harden/approval-wait.ts)", holds("if (await hardenLateAnswer(this.lateAnswers(), id, req, by, e)) return;")],
  // --- a new worktree's storage check (#224; docs/harden/UPSTREAM-DEVIATIONS.md); apps/server/test/harden-start-waits-on-cleanup.test.ts, harden-storage-meter.test.ts and harden-storage-admission.test.ts run it
  ["apps/server/src/services/container.ts", "a session's start never waits for a storage walk and waits for the cleanup at most `ALLOCATE_WAIT_MS`; a refusal is told in the inbox, and a budget nobody set only warns (`HardenStorageAdmission`, harden/storage-admission.ts)", holds('import { HardenStorageAdmission } from "../harden/storage-admission";'), holds("beforeAllocate: () => storageAdmission.gate(),"), holds("const storageAdmission = new HardenStorageAdmission({")],
  ["apps/server/src/server.ts", "the storage admission starts with the server and launches again the sessions a restart left in `starting` (harden/storage-admission.ts)", holds("services.storageAdmission.start();"), holds(".relaunchOrphans()"), holds("services.storageAdmission.stop();")],
  ["apps/server/src/services/sessions/launcher.ts", "a start's first message is kept until the runner took it, so a session launched again after a restart gets it once (`hardenKeepFirstInput`, harden/first-input.ts)", holds('import { hardenFirstInputDelivered, hardenKeepFirstInput } from "../../harden/first-input";'), holds("hardenKeepFirstInput(this.deps.repo, sessionId, opts.input);"), holds("hardenFirstInputDelivered(repo, sessionId);")],
  ["apps/server/src/services/sessions/session-service.ts", "a queued start retried by the queue keeps its storage waiting reason (`hardenKeepsWaiting`, harden/allocate-gate.ts)", holds('import { hardenKeepsWaiting } from "../../harden/allocate-gate";'), holds("!hardenKeepsWaiting(s.workspace.waiting)")],
  ["apps/server/src/routes/api.ts", "a storage budget set in Settings is enforced from then on (`hardenNoteBudgetSet`, harden/storage-admission.ts)", holds('import { hardenNoteBudgetSet } from "../harden/storage-admission";'), holds("s.settings.update(hardenNoteBudgetSet(patch))")],
  ["apps/server/src/routes/execution.ts", "Settings → Storage & runners reads the admission status and retries waiting sessions (harden/storage-admission.ts)", holds('.get("/storage/admission"'), holds("s.storageAdmission.status()"), holds('.post("/storage/retry-waiting"'), holds("s.storageAdmission.retryWaiting()")],
  ["apps/server/src/services/sessions/storage.ts", "the storage page lists rows with the last known sizes and total, never waiting for a walk (`known`, `hardenLastTotal`)", holds("const size = this.meter.known(path);"), holds("...hardenLastTotal(this.meter),")],
  ["apps/server/src/services/sessions/storage-meter.ts", "the meter counts a hard-linked file once, keeps one walk in flight and never makes a caller wait for one", holds("bytes += s.nlink > 1 ? s.size / s.nlink : s.size;"), holds("if (this.refreshing) return this.refreshing;"), holds("known(path: string): Size | null {"), holds("export function hardenLastTotal(")],
  ["apps/web/src/components/settings/storage.tsx", "Settings → Storage & runners shows the banner for refused starts (`StorageAdmissionBanner`, components/harden/storage-banner.tsx)", holds('import { StorageAdmissionBanner } from "@/components/harden/storage-banner";'), holds("<StorageAdmissionBanner />")],
  ["apps/web/src/lib/inbox.ts", "the inbox groups the storage item (`storage_blocked`)", holds('{ id: "storage_blocked", title: "Workspace storage", filter: "problems" },')],
  ["apps/web/src/components/inbox/inbox-actions.tsx", "the storage item opens Settings → Storage & runners", holds('case "storage_blocked":')],
  // --- the factory's reviewers compare exact commits, fetched before they start (#230; docs/harden/UPSTREAM-DEVIATIONS.md); apps/server/test/harden-review-base.test.ts runs it
  ["apps/server/src/services/factory/factory-service.ts", "the factory's reviewer sessions get the review-base resolver: the base and head fetched into the project's repository (`resolveReviewBase`, harden/review-base.ts)", holds('import { resolveReviewBase } from "../../harden/review-base";'), holds("reviewBase: (projectId, { cwd, ...req }) =>")],
  ["apps/server/src/services/factory/factory-service.ts", "in a project without GitHub the reviewer compares with the local base branch by name (docs/harden/UPSTREAM-DEVIATIONS.md, row 15); apps/server/test/harden-local-work-safety.test.ts runs it", /reviewBase: \(projectId, \{ cwd, \.\.\.req \}\) =>\s*deps\.projects\.get\(projectId\)\.kind === "local"\s*\? Promise\.resolve\(null\)\s*: resolveReviewBase\(/],
  ["apps/server/src/services/factory/sessions.ts", "a whole review resolves its exact commits before the reviewer starts and passes them to its prompt", holds("base = await this.reviewBase(item.projectId, {"), holds("reviewerPrompt(item, vision, note, localBase, autoMerge, lessons, base)")],
  ["apps/server/src/services/factory/prompts.ts", "the reviewer's prompt names the merge base and head (`git diff <merge-base>...<head>`) instead of a base branch by name", holds('import { type ReviewBase, reviewBaseLine } from "../../harden/review-base";'), holds("reviewBaseLine(base)")],
  ["apps/server/src/services/factory/reviewer.ts", "a re-check's prompt gets the merge base of the new head and the freshly fetched base", holds("await ctx.sessions.reviewBase(item.projectId, {"), holds("return recheckPrompt(item, oldHead, newHead, base, fresh, cause, at?.mergeBase ?? null);")],
  ["apps/server/src/services/factory/prompts-integration.ts", "a re-check's fallback diff names the merge base, not the base branch", holds("const whole = mergeBase"), holds("return newCommitsPrompt(item, pr, approved, oldHead, newHead, base, fresh, whole);")],
  // --- inside the own worktree no home ask; CodeDen's home refused at every level; every session told to stay in its folder (#235; docs/harden/UPSTREAM-DEVIATIONS.md rows 16-18); packages/providers/test/harden-own-worktree.test.ts and apps/server/test/harden-worktree-rule.test.ts run it
  ["packages/providers/src/harden/here-glued.ts", "a path glued to the shell's own folder (`$PWD..`, `$(pwd)-old`) is read from the folder it names", "gluedHere"],
  ["packages/providers/src/policy/paths.ts", "a path glued to the shell's own folder is resolved from it (`gluedHere`)", holds('import { gluedHere } from "../harden/here-glued";'), holds("else value = gluedHere(value, ctx);")],
  ["packages/providers/src/policy/variables.ts", "the shell's own folder filled into a word keeps a name glued to it (`hereFor`, `gluedSubstitution`)", holds('import { gluedSubstitution, hereFor } from "../harden/here-glued";'), holds("const glued = how.keepHere ? word : gluedSubstitution(word);"), holds("hereFor(rest)")],
  ["packages/providers/src/harden/inline-script-reason.ts", "an inline script that writes files and uses an outside path only as text asks at Auto alone, with a reason that says so (`inlineScriptWrite`), and a sign-in it uses as text isn't read (`inlineScriptRead`)", "inlineScriptWrite", "inlineScriptRead", "scriptTextUse"],
  ["packages/providers/src/policy/risk.ts", "a one-liner's paths are judged by how the script uses them (`inlineScriptWrite`, `inlineScriptRead`)", holds('import { inlineScriptRead, inlineScriptWrite } from "../harden/inline-script-reason";'), holds("const write = inlineScriptWrite(target, classifyWrite(target, here), text, () =>"), holds("found.push(inlineScriptRead(item, classifyRead(item, here), text));")],
  ["packages/providers/src/policy/provider-logins.ts", "message text that names a login opens nothing (`withoutMessages`)", holds("withoutMessages(bin, tokens.slice(1)),")],
  ["packages/providers/src/harden/home-refusal.ts", "CodeDen's own home and the sign-ins are refused at every level, with a message that says what to do instead", "homeRefusal", "risk.login"],
  ["packages/providers/src/claude/permissions.ts", "Claude's denial refuses CodeDen's home at every level (`homeRefusal`)", holds('import { homeRefusal } from "../harden/home-refusal";'), holds("const refused = homeRefusal(risk);")],
  ["packages/providers/src/opencode/policy.ts", "OpenCode's gate refuses CodeDen's home at every level (`homeRefusal`)", holds('import { homeRefusal } from "../harden/home-refusal";'), holds('if (refused) return { kind: "deny", message: refused };')],
  ["packages/providers/src/acp/policy.ts", "an ACP agent's gate refuses CodeDen's home at every level (`homeRefusal`)", holds('import { homeRefusal } from "../harden/home-refusal";'), holds('if (refused) return { kind: "deny", message: refused };')],
  ["packages/providers/src/codex/approvals.ts", "Codex's command, file and permission requests on CodeDen's home are declined at every level (`codexHomeRefused`)", holds('import { codexHomeRefused } from "../harden/home-refusal-codex";'), holds('if (codexHomeRefused(ac, p, item, risk)) return { decision: "decline" };'), holds('if (codexHomeRefused(ac, p, item, risk)) return { permissions: {}, scope: "turn" };')],
  ["apps/server/src/services/sessions/launcher.ts", "every session's prompt ends with the rule to stay in its own folder (`withWorktreeRule`, harden/worktree-rule.ts)", holds('import { withWorktreeRule } from "../../harden/worktree-rule";'), holds("const base = withWorktreeRule(")],
  ["apps/server/src/services/files/fs-browser.ts", "a new folder is refused in the app's home, compared as the file system compares names (`hardenInsideHome`, harden/create-folder-guard.ts)", holds('import { hardenInsideHome } from "../../harden/create-folder-guard";'), holds("hardenInsideHome(dataHome, parent) ||")],
  // --- paths built from where the shell is read where they lead; a path that starts with a value only known when it runs asks when it leaves that folder (docs/harden/UPSTREAM-DEVIATIONS.md row 23); packages/providers/test/harden-here-forms.test.ts runs it
  ["packages/providers/src/harden/here-forms.ts", "`$(pwd)/…`, `\"$pwd\\…\"`, `(Get-Location).Path + '…'` and the folders printed for where the shell is are read as the path they name", "hereWord", "hereExpression"],
  ["packages/providers/src/harden/here-readings.ts", "a command line with such a form is also judged with each form written as its path", "hereReadings"],
  ["packages/providers/src/policy/shell-readings.ts", "the readings of a command line are joined by those with where the shell is written as a path (`hereReadings`)", holds('import { hereReadings } from "../harden/here-readings";'), holds("...hereReadings(() => groupInputs(parseShell(src, dialect, mode)), ctx, scope),")],
  // --- Unrestricted is chosen on the computer running CodeHarden (docs/harden/UPSTREAM-DEVIATIONS.md row 47); apps/server/test/harden-this-computer.test.ts and apps/web/test/harden-unrestricted-here.test.tsx run it
  ["apps/server/src/harden/this-computer.ts", "a request from another device that newly sets Unrestricted is refused (`setsUnrestricted`, harden/unrestricted-here.ts)", holds("if (setsUnrestricted(method, path, body, levels)) throw forbidden(UNRESTRICTED_HERE_MESSAGE);")],
  ["apps/server/src/routes/api.ts", "the guard compares with the levels that are set now", holds("settings: () => s.settings.get().autonomy.default,"), holds("session: (id) => s.sessionRepo.get(id).autonomy,")],
  ["apps/web/src/components/thread/unrestricted-confirm.tsx", "every level picker knows whether Unrestricted can be chosen on this device (`useUnrestrictedHere`)", holds('import { useUnrestrictedHere } from "@/components/harden/unrestricted-here";'), holds("const elsewhere = useUnrestrictedHere();")],
  ["packages/providers/src/harden/unknown-start.ts", "a path that starts with a value only known when it runs asks when the rest leaves that folder or names CodeDen's home", "unknownStartRisk"],
  ["packages/providers/src/policy/risk.ts", "every simple command is checked for such a path (`unknownStartRisk`)", holds('import { unknownStartRisk } from "../harden/unknown-start";'), holds("found.push(unknownStartRisk(cmd, ctx) ?? SAFE);")],
  // --- each session's own temp folder, explicit writes to the system temp folders ask at Auto, a container given the Docker socket asks at Auto (#235 follow-up; docs/harden/UPSTREAM-DEVIATIONS.md rows 24-25); packages/providers/test/harden-session-temp.test.ts, harden-docker-socket.test.ts and apps/runner/test/harden-session-temp.test.ts run it
  ["apps/runner/src/harden/session-temp.ts", "the runner makes each session's own temp folder and points TMPDIR, TMP and TEMP at it", "hardenSessionTemp", "releaseSessionTemp"],
  ["apps/runner/src/session-host.ts", "a session opens with its own temp folder, and a folder of its own is removed when it ends", holds('import { hardenSessionTemp, releaseSessionTemp } from "./harden/session-temp";'), holds("const own = hardenSessionTemp(this, cmd.options, {"), holds("releaseSessionTemp(this, sessionId);"), holds("releaseSessionTemp(this, cmd.sessionId);")],
  ["apps/runner/src/workspace/recovery.ts", "the session's own temp folder doesn't keep its worktree from being cleaned up (`withoutSessionTemp`)", holds('import { withoutSessionTemp } from "../harden/session-temp";'), holds("const ignored = withoutSessionTemp(cwd, listed);")],
  ["packages/contracts/src/index.ts", "exports the name and marker of the runner's temp folder in a checkout", /export \* from "\.\/harden-session-temp"/],
  ["apps/server/src/execution/box-git.ts", "a Box backup leaves out the runner's own temp folder and still refuses every other ignored file (`HARDEN_BOX_SKIP`, harden/box-session-temp.ts); apps/server/test/harden-box-session-temp.test.ts runs it", holds('import { HARDEN_BOX_SKIP } from "../harden/box-session-temp";'), holds("skip=$(harden_skip)"), holds('if grep -Ev "^\\"?\\\\$skip/" "$tmp/ignored" >/dev/null; then exit 43; fi')],
  ["packages/providers/src/harden/session-temp.ts", "the session's own temp folder is the only temp root the rules know", "sessionTempContext", "ownTempRoots"],
  ["packages/providers/src/policy/paths.ts", "the rules' temp roots are the session's own temp folder when it has one (`ownTempRoots`)", holds('import { ownTempRoots } from "../harden/session-temp";'), holds("return ownTempRoots(ctx) ?? ctx.tempRoots ?? osTempRoots(ctx.platform);")],
  ["packages/providers/src/claude/session.ts", "Claude's policy knows the session's own temp folder (`sessionTempContext`)", holds('import { sessionTempContext } from "../harden/session-temp";'), holds("...sessionTempContext(opts),")],
  ["packages/providers/src/opencode/session.ts", "OpenCode's policy knows the session's own temp folder (`sessionTempContext`)", holds('import { sessionTempContext } from "../harden/session-temp";'), holds("...sessionTempContext(opts),")],
  ["packages/providers/src/acp/policy.ts", "an ACP agent's policy knows the session's own temp folder (`sessionTempContext`)", holds('import { sessionTempContext } from "../harden/session-temp";'), holds("...sessionTempContext(opts),")],
  ["packages/providers/src/harden/codex-temp.ts", "Codex's sandbox may write the session's own temp folder, not /tmp", "hardenCodexSandbox", "hardenCodexConfig"],
  ["packages/providers/src/codex/session.ts", "Codex's classifier and its own sandbox know the session's own temp folder", holds('import { hardenCodexConfig, hardenCodexSandbox } from "../harden/codex-temp";'), holds("sandboxPolicy: hardenCodexSandbox(opts),"), holds("config: hardenCodexConfig(opts),"), holds("codexSandboxMismatch(reported, hardenCodexSandbox(this.currentOptions()))"), holds("...sessionTempContext(this.opts),")],
  ["packages/providers/src/harden/docker-socket.ts", "a container given the Docker socket asks at Auto", "dockerSocketRisk"],
  ["packages/providers/src/policy/risk.ts", "every command is checked for a container given the Docker socket (`dockerSocketRisk`)", holds('import { dockerSocketRisk } from "../harden/docker-socket";'), holds('found.push(dockerSocketRisk(tokens[0] ?? "", args, here) ?? SAFE);')],
  // --- upstream 0.13's code, guarded in that sync's merge (#204; docs/harden/UPSTREAM-DEVIATIONS.md)
  ["apps/desktop/src/main/boot-page.ts", "the product's name in the desktop window's loading page (its title, its status label and its text)", productNameOnlyByConstant],
  ["apps/server/src/services/voice/hints/dictation-hints.ts", "the text scanned for dictation hints is capped per message (`capDictationHintText`, services/harden/dictation-hints-cap.ts)", holds('import { capDictationHintText } from "../../harden/dictation-hints-cap";'), holds(".map(capDictationHintText)")],
  ["apps/runner/src/workspace/recovery.ts", "ignored files count as disposable only as a whole known build folder (`hardenIgnoredOutputHazard`, apps/runner/src/harden/ignored-output.ts)", holds('import { hardenIgnoredOutputHazard } from "../harden/ignored-output";'), holds("return hardenIgnoredOutputHazard(ignored);")],
  ["apps/server/src/services/sessions/launcher.ts", "a fork sandbox gets its sign-in the fork's way, not as a delegated credential (`hardenSignInDelivered`, harden/sandboxes/sign-in-delivered.ts)", holds('import { hardenSignInDelivered } from "../../harden/sandboxes/sign-in-delivered";'), holds("if (hardenSignInDelivered(this.deps.sandboxes, session)) return undefined;")],
  ["apps/server/src/harden/this-computer.ts", "the factory tutorial is for this computer only, reading it included (docs/harden/UPSTREAM-DEVIATIONS.md, row 27)", holds('{ method: "GET", path: "/tutorial" },'), holds('{ method: "POST", path: "/tutorial/open" },'), holds('{ method: "POST", path: "/tutorial/answer" },')],
  ["apps/server/src/routes/api.ts", "a project's own work, kept on this computer, is merged, closed and undone from this computer only (harden/this-computer.ts; docs/harden/UPSTREAM-DEVIATIONS.md, row 42)", /hardenThisComputer\(\s*\(\) => s\.settings\.get\(\),[\s\S]*?\},\s*\(\) => s\.projects\.list\(\),\s*\)/],
  ["apps/web/src/components/github/pr-details.tsx", "on another device a line stands in place of the buttons of a pull request kept on this computer (`useLocalWorkHere`, components/harden/another-device.ts; row 42); apps/web/test/harden-local-work-here.test.tsx runs it", holds('import { useLocalWorkHere } from "@/components/harden/another-device";'), holds("const elsewhere = useLocalWorkHere(pr);"), holds("{!isFramed && !elsewhere && (")],
  ["apps/web/src/components/den/window/decision.tsx", "the Den's window has that line too (`useLocalWorkHere`)", holds('import { useLocalWorkHere } from "@/components/harden/another-device";'), holds("const elsewhere = useLocalWorkHere(pr);"), holds("if (elsewhere) return <p")],
  ["apps/web/src/components/inbox/inbox-actions.tsx", "the inbox has that line in place of Merge (`useAnotherDevice`)", holds("const isElsewhere = useAnotherDevice() && !!item.pr && isLocalWorkUrl(item.pr.url);"), holds("{isElsewhere ? (")],
  // --- diffs, merges and checks of local work (docs/harden/UPSTREAM-DEVIATIONS.md row 46); apps/server/test/harden-local-work-safety.test.ts runs it
  ["apps/server/src/services/local-work/git.ts", "each file is shown with its own patch, and a local merge keeps files git ignores (harden/local-work.ts)", holds("hardenPatches(patches, files)"), holds('"--ignore-submodules=none"'), holds('"--no-overwrite-ignore"'), holds("/would be overwritten|would lose untracked files/i"), holds("entry: head,"), lacks("patchesOf(")],
  ["apps/server/src/services/local-work/changes.ts", "an approval holds for git's own ids of a local change, its checks come from the base branch, and a failed one stays failed at its head (harden/local-work.ts)", holds("diffKey: hardenChangeKey(files)"), holds("const { commands, problem } = await checks.listAt(project, base);"), holds("const next = hardenWithChecked(change, head, tree, runOf);"), holds("const last = hardenLastRun(change, head, runOf);"), holds("checks: checked.checks,"), lacks("prDiffKey(")],
  ["apps/server/src/services/local-work/checks.ts", "a local project's checks come from a commit of its base branch (`hardenConfigAt`, harden/local-work.ts)", holds("await hardenConfigAt(this.deps.exec, project.path, commit)"), holds("const current = now && isFor(now, tree, commands) ? now : null;"), holds("if (now && isFor(now, request.tree, commands) && !now.isCancelled) return;"), lacks("readProjectConfig(")],
  ["apps/server/src/services/local-work/merge.ts", "the factory waits while the base branch's list of checks can't be used", holds('if (req.by === "factory" && now.problem)')],
  ["apps/server/src/services/factory/diff-key.ts", "the key is read with the fork's patch lines", holds('import { HUNK_HEADER } from "../../harden/patch-lines";'), holds("const mode = f.mode ? [f.mode] : [];"), holds("f.status, body, ...mode]"), holds("{ blob: f.sha }, ...mode]")],
  ["apps/server/src/services/factory/github-port-prs.ts", "the key has the modes of the changed files (harden/head-modes.ts); apps/server/test/harden-head-modes.test.ts runs it", holds("await hardenWithModes(github, projectId, headSha, files)"), holds("modes.files && prDiffKey(modes.files, files.length)")],
  ["apps/server/src/services/workbench/diff-files.ts", "each file is shown with its own patch (harden/patch-lines.ts); apps/server/test/harden-patch-lines.test.ts runs it", holds("diff.split(FILE_START)"), holds("hardenPatchHeader(chunk)")],
  ["apps/server/src/services/local-work/factory-port.ts", "the factory asks for the checks of the base branch's own commit, and waits while its list can't be used", holds("problem: list }"),holds("await this.work.checks.commandsAt(project, tip)"), holds("await checks.commandsAt(project, sha)")],
  ["apps/server/src/services/factory/status.ts", "the factory's status lists the checks a local change has to pass (`hardenShownChecks`, harden/local-work.ts)", holds("localChecks: await hardenShownChecks(ctx.exec, project),")],
  ["packages/contracts/src/local-work.ts", "a local change keeps what its checks ran on at its head", holds("hardenChecked: z.object({ headSha: z.string(), trees: z.array(z.string()) }).optional(),")],
  ["packages/contracts/src/index.ts", "exports what Automatic means for a factory's reviewer", /export \* from "\.\/harden-reviewer"/],
  ["apps/server/src/services/container.ts", "the factory's app preview stays off, and leaves the person's checkout alone, until turned on (harden/factory-preview.ts)", holds('import { hardenFactoryCheckout, hardenFactoryPreviews } from "../harden/factory-preview";'), holds("hardenFactoryPreviews("), holds("hardenFactoryCheckout(new Checkout(")],
  ["apps/server/src/services/factory/ci-watch.ts", "with \"Require CI\" on, a pull request no CI applies to waits and is then stuck, never merged without checks (`hardenNoCiDecision`, harden/factory-ci.ts)", holds('import { hardenNoCiDecision, hardenRequiresCi } from "../../harden/factory-ci";'), holds("const requireCi = hardenRequiresCi(loop, ctx.projects.get(item.projectId));"), holds("const harden = hardenNoCiDecision(expected, requireCi, timeout);"), holds("if (harden) return harden;")],
  ["apps/server/src/services/factory/github-port.ts", "a pending `CodeHarden verification` status is never running CI for the factory (`hardenFactoryPrChecks`, harden/factory-ci-checks.ts)", holds('import { hardenFactoryCommitChecks, hardenFactoryPrChecks } from "../../harden/factory-ci-checks";'), holds("const ci = hardenFactoryPrChecks(pr.checks);"), holds("return hardenFactoryCommitChecks(states);")],
  ["apps/server/src/services/factory/legacy-ci.ts", "an item stuck because CI could never run stays stuck until the person retries it (`hardenKeepsStuckCi`, harden/factory-ci.ts)", holds('import { hardenKeepsStuckCi } from "../../harden/factory-ci";'), holds("if (hardenKeepsStuckCi()) return false;")],
  ["apps/server/src/services/factory/setup-guide.ts", "the guided setup knows a factory that requires CI in a project without any (`HardenSetupCi`, harden/factory-setup-ci.ts)", holds('import { HardenSetupCi } from "../../harden/factory-setup-ci";'), holds("this.ci = new HardenSetupCi(deps);")],
  ["apps/server/src/mcp/tools/factory-setup/index.ts", "the setup's status says when CI is missing, and the person can choose what to do (`choose_missing_ci`)", holds("const ci = await ctx.services.factorySetup.ci.notice(state.projectId);"), /setAutonomyMode,\n\s+chooseMissingCi,/],
  ["apps/server/src/mcp/tools/factory-setup/mode.ts", "switching a factory on says when CI is missing", holds("...(await services.factorySetup.ci.notice(id)),")],
  ["apps/server/src/services/orchestration/factory-guide.ts", "the orchestrator's guide says what a project without CI means here", /\$\{HARDEN_GUIDE_CI_CHECK\}/, /\$\{HARDEN_SETUP_CI_STEP\}/],
  ["apps/web/src/components/factory/limits-advanced.tsx", "the setting is called what the held pull request calls it, and its help says what it does here", holds("label={HARDEN_REQUIRE_CI_LABEL}"), holds("help={HARDEN_REQUIRE_CI_HELP}")],
  ["apps/web/src/components/factory/factory-panel.tsx", "the factory's facts say that CI is required, not only when found", holds('["CI", f.tuning.requireCi ? "required" : "optional"],')],
  ["apps/server/src/services/updates/cli-updates.ts", "an agent CLI's release is offered once 48 hours public, installed without install scripts when it declares none, and only by a command that names it (harden/cli-update-wait.ts)", holds('import { hardenAgedRelease, hardenCliPlan } from "../../harden/cli-update-wait";'), holds("return hardenAgedRelease(DEFAULT_REGISTRY, pkg, latest, fetcher);"), holds("({ command, error } = hardenCliPlan(command, error, latest));")],
  ["packages/providers/src/antigravity/adapter.ts", "Antigravity doesn't start in a workspace with a repository's own agent config unless the person allowed it (`hardenCheckWorkspaceConfig`, harden/workspace-config.ts)", holds('import { hardenCheckWorkspaceConfig } from "../harden/workspace-config";'), holds("hardenCheckWorkspaceConfig(opts, this.displayName);")],
  ["apps/web/src/routes/setup.tsx", "first-run setup leaves the reviewer on Automatic (components/harden/setup-reviewer.ts; docs/harden/UPSTREAM-DEVIATIONS.md, row 35)", holds("hardenSetupSuggestion(forAll(suggested.choice))"), holds("hardenSetupIntro(suggested.name, choices.reviewer)")],
  ["apps/web/src/components/settings/agent-defaults.tsx", "the suggestion link leaves the reviewer as it is (components/harden/setup-reviewer.ts; docs/harden/UPSTREAM-DEVIATIONS.md, row 35)", holds("const offered = hardenSuggestedJobs(jobs);"), holds("onClick={() => onChange(forAll(suggested.choice, offered))}")],
  // --- the vision the project manager reads: the fork's own text in a file upstream ships too
  [".codeden/VISION.md", "the fork's own vision (a conflict on this file is resolved to the fork's text)", visionOpensWithTheForksSentence],
  // --- an agent's change to the project vision (docs/harden/UPSTREAM-DEVIATIONS.md row 34); apps/server/test/harden-vision-ask.test.ts runs it
  ["apps/server/src/services/factory/setup-vision.ts", "a change that drops or narrows a protected area is asked about with all its lines, and one that looks like it holds a secret is refused in a GitHub project (harden/vision-ask.ts)", holds("const planned = () => hardenVisionPlan(this.plan(projectId, req), project());"), holds("const plan = await this.agreements.before(projectId, planned);"), holds('if (!hardenVisionAsks(plan)) return { status: "written", ...(await this.save(plan)) };'), holds("const question = hardenVisionProposal(plan, project(), visionQuestion);"), holds("const save = () => this.save(planned());")],
  ["apps/server/src/mcp/tools/factory-setup/index.ts", "the vision tool goes through the asking path and says which saves ask (harden/vision-ask.ts)", holds("await services.factorySetup.changeVision(id, input, turn, signal);"), "HARDEN_VISION_ASKS"],
  ["apps/server/src/services/orchestration/factory-guide.ts", "the guide says which saves of a vision ask (harden/vision-ask.ts)", "HARDEN_VISION_ASKS"],
  // --- a session continued on another place keeps who started the work; apps/server/test/harden-handoff-rules.test.ts runs it
  ["apps/server/src/harden/sandboxes/handoff/start-new.ts", "the new session records the work's starter before it runs (`inheritedStarter`)", holds("const starter = inheritedStarter(source);"), holds('kind: "handoff", ...starter')],
  ["apps/web/src/components/thread/cards/question-card.tsx", "a question's card shows the changed lines it is about (components/harden/question-diff.tsx)", holds("<QuestionDiff diff={q.hardenDiff} />")],
  ["apps/web/src/components/den/live/needs.ts", "a question about changed lines is answered on its card, not in the Den", holds("!first.hardenDiff &&")],
  // --- find in session (#284); apps/web/test/find-in-session.test.tsx and apps/server/test/find-in-session.test.ts run it
  ["packages/contracts/src/search.ts", "a transcript search can be of one session", holds("sessionId: Id.optional(),")],
  ["apps/server/src/services/search/search.ts", "one session's search reads that session's rows (`sessionCandidates`, services/search/session-candidates.ts)", holds("return sessionCandidates<CandidateRow>(db, from, column, params);")],
  ["apps/web/src/lib/api/http-client.ts", "the session a search is of reaches the server", holds('if (sessionId) params.set("sessionId", sessionId);')],
  ["apps/web/src/lib/shortcuts.ts", "Ctrl/Cmd+F is in the shortcut registry", holds('{ id: "find", combo: "mod+f", label: "Find in session", group: "Navigation" },')],
  ["apps/web/src/components/thread/thread-view.tsx", "the find bar over a thread's transcript, and the transcript at the match it found", holds("<FindInSession session={session} onFound={found.onFound} />"), holds("focusItemId={found.focusItemId}"), holds("focusTimes={found.focusTimes}")],
  ["apps/web/src/components/thread/transcript.tsx", "the transcript goes to the same match again when asked", holds("const asked = `${focusItemId}:${focusTimes}`;")],
  ["apps/web/src/components/thread/thread-menu.tsx", "Find in session in the thread's menu", holds("{find.item}"), holds("onCloseAutoFocus={find.onCloseAutoFocus}")],
];

/**
 * Call sites that an open sync brings: the fork's change goes into that sync's merge. Each row is
 * `[arrives, file, what, ...needs]`, the same as a CALL_SITES row after `arrives`, a file the sync
 * adds: the row is checked only once `arrives` exists, so it can land before the sync. For a call
 * site in a file the sync adds, `arrives` is that file; for one in a file `harden` already has,
 * it is another file the same sync adds. After the sync has merged, move each row into CALL_SITES
 * (without `arrives`), where a file that is gone fails.
 */
// biome-ignore format: one entry per line, read as a table
const CALL_SITES_ON_ARRIVAL = [
  // --- upstream 0.15's code (#247)
  ["apps/web/src/components/den/use-den-attention.ts", "apps/web/src/components/shell/sidebar/sidebar-footer.tsx", "the Dev Servers entry, directly under Usage in the sidebar's footer", /<span className="flex-1 truncate">Usage<\/span>\n\s+<\/NavRow>\n\s+<DevServersNavRow \/>/],
  // --- upstream 0.15's process and model names, read in one pass (#247; docs/harden/UPSTREAM-DEVIATIONS.md row 31); packages/providers/test/harden-one-pass-patterns.test.ts runs the patterns
  ["packages/providers/src/processes/rows.ts", "packages/providers/src/processes/rows.ts", "a process path's trailing slashes are read in one pass (harden/one-pass-patterns.ts)", holds('import { TRAILING_SLASHES } from "../harden/one-pass-patterns";'), holds('.replace(TRAILING_SLASHES, "")')],
  ["packages/providers/src/processes/programs.ts", "packages/providers/src/processes/programs.ts", "a program's bundle and version are read in one pass (harden/one-pass-patterns.ts)", holds('import { BUNDLE_NAME, NAME_VERSION } from "../harden/one-pass-patterns";'), holds("BUNDLE_NAME.exec(path)?.[1]"), holds('name.replace(NAME_VERSION, "")')],
  ["packages/providers/src/processes/rows.ts", "packages/providers/src/antigravity/models.ts", "a listed model's line and label are read in one pass (harden/one-pass-patterns.ts)", holds('import { LABEL_LEVEL, modelLine } from "../harden/one-pass-patterns";'), holds('label.replace(LABEL_LEVEL, "")'), holds("const model = modelLine(line);")],
  // --- upstream 0.18's code
  [LOCAL_WORK, "apps/web/src/components/den/den-update.tsx", "the product's name in the Den's update notice, and what is new in this product's own words", productNameOnlyByConstant, holds('import { WhatsNewDialog } from "@/components/harden/whats-new/whats-new-dialog";')],
];

/**
 * More rows of CALL_SITES_ON_ARRIVAL, checked with it: the call sites of the fork's tutorial guard
 * and of its automatic reviewer (#247; docs/harden/UPSTREAM-DEVIATIONS.md, rows 27 and 28). A table
 * of their own only so that the two pull requests that prepare that sync don't conflict.
 */
// biome-ignore format: one entry per line, read as a table
const GUARD_CALL_SITES_ON_ARRIVAL = [
  ["apps/server/src/services/factory/tutorial/tutorial-service.ts", "apps/server/src/services/container.ts", "the tutorial sees that app previews are off (harden/tutorial-guard.ts)", holds("previews: hardenTutorialPreviews(previews, hardenPreviewSettings),")],
  ["apps/server/src/services/factory/tutorial/tutorial-service.ts", "apps/server/src/services/factory/tutorial/tutorial-service.ts", "while app previews are off, the tutorial stops before an answer is carried out and before a step does anything (harden/tutorial-guard.ts)", /const held = hardenTutorialHeld\(this\.current\(\) \?\? t, this\.deps\.previews, answer\.do\);\n\s+if \(held\) return this\.save\(held\);[\s\S]*this\.steps\.answer\(/, /const held = hardenTutorialHeld\(t, this\.deps\.previews\);\n\s+if \(held\) return this\.save\(held\);\n\s+t = await this\.steps\.carryOut\(/],
  ["apps/server/src/services/factory/tutorial/tutorial-service.ts", "apps/server/src/services/factory/reviewer-choice.ts", "Automatic reviews on another provider than the builder's while one is available (harden/automatic-reviewer.ts)", holds("const other = hardenAutomaticReviewer(input, REVIEW_ORDER, isAbsent);"), /if \(other && "on" in other\)\n?\s*return \{ wait: false, provider: other\.on,/, holds("if (other) return fallback(input, other.instead_of);")],
  ["apps/server/src/services/factory/tutorial/tutorial-service.ts", "apps/server/src/services/orchestration/factory-guide.ts", "the orchestrator's guide says who reviews on Automatic", "HARDEN_AUTOMATIC_REVIEWER"],
  ["apps/server/src/services/factory/tutorial/tutorial-service.ts", "apps/web/src/components/factory/agents-tuning.tsx", "a factory's settings say who reviews on Automatic", /hint=\{`Automatic: [^`]*\$\{HARDEN_AUTOMATIC_REVIEWER\}/, /autoDescription=\{`Automatic: [^`]*\$\{HARDEN_AUTOMATIC_REVIEWER\}/],
  ["apps/server/src/services/factory/tutorial/tutorial-service.ts", "apps/web/src/components/settings/agent-defaults.tsx", "the app's settings say who reviews on Automatic", /auto: `Automatic: \$\{HARDEN_AUTOMATIC_REVIEWER\}`,/],
];

/**
 * Upstream changes the owner decided CodeHarden does not take (docs/harden/UPSTREAM-DEVIATIONS.md,
 * "Upstream changes not taken"). A sync leaves each out in its merge resolution, with anything
 * upstream builds on it later. Each entry: `change` names it, `files` are its own files, which
 * must not exist, and `code` is what its code says, which no product file in scope may say
 * (comments don't count). A hit means a sync brought it back.
 */
// None now: #696 and the rest of #665 were taken on 2026-12-30 (the owner's decision).
const NOT_TAKEN = [];

/** What of NOT_TAKEN a tree holds, as messages: `files` are the paths in scope, read with `readFile`. */
function notTakenProblems(files, readFile, entries = NOT_TAKEN) {
  const problems = [];
  for (const { change, files: own, code } of entries) {
    for (const file of own) {
      if (readFile(file) !== null) problems.push(`${file} exists: it is ${change}'s own file.`);
    }
    for (const file of files) {
      const text = readFile(file);
      if (text === null) continue;
      const lines = codeLines(file, text);
      const at = lines.findIndex((line) => code.test(line));
      if (at >= 0) problems.push(`${file} has ${change}'s code: ${lines[at].trim().slice(0, 160)}`);
    }
  }
  return problems;
}

/** The CALL_SITES_ON_ARRIVAL problems in a tree, read with `readFile`; rows not yet arrived are skipped. */
function arrivalProblems(rows, readFile) {
  return rows
    .map(([arrives, ...site]) => {
      if (readFile(arrives) === null) return null;
      return callSiteProblem(site, readFile(site[0]));
    })
    .filter(Boolean);
}

/**
 * The credit on top of README.md: the first line and the sentence that says where the text comes
 * from. Unlike the checks above, this one and README_ALLOWED hold this repository's own prose: a
 * fork that rewrites its README for its own product changes both to match.
 */
const README_CREDIT = [
  "> **CodeHarden** is a hardened fork of [CodeDen](https://github.com/leonvanzyl/codeden)",
  "> The README below is derived and adapted from the [CodeDen repository](https://github.com/leonvanzyl/codeden).",
];

/**
 * The mentions of upstream that stay in README.md below the credit: `[section, text, reason]`,
 * where the section is the line's nearest `## ` heading. Each is upstream itself, not this
 * product. Everything else below the credit says CodeHarden and gives the fork's own command,
 * home, port and links.
 */
// biome-ignore format: one entry per line, read as a table
const README_ALLOWED = [
  ["Make your own hardened fork", /^CodeHarden follows CodeDen: /, "the upstream this fork follows"],
  ["Make your own hardened fork", /\| `UPSTREAM_REPO` \| The repository you follow \| `leonvanzyl\/codeden` \|/, "the value of UPSTREAM_REPO here: upstream's repository"],
  ["Make your own hardened fork", /its own app next to CodeHarden and CodeDen: /, "the upstream app, which a fork's app also stays apart from"],
  ["Make your own hardened fork", /The "CodeDen" wording inside the UI is not changed by any of this\./, "what the UI's ordinary sentences still say"],
  ["Make your own hardened fork", /brings upstream CodeDen's own names back/, "what this guard looks for"],
  ["Contributing", /\[CHANGELOG\.md\]\(CHANGELOG\.md\) for upstream CodeDen's own changes\./, "CHANGELOG.md is upstream's changelog; the fork's is CODEHARDEN-CHANGELOG.md"],
];

/**
 * What is wrong with README.md as a list of messages (empty when it is as the fork left it):
 * the credit is gone or changed, or a line below it names upstream (its name in any case, so
 * also its package, command, home and website, or its port) outside README_ALLOWED.
 */
function readmeProblems(text, used = new Set()) {
  const lines = text.split("\n");
  const end = lines.findIndex((line) => !line.startsWith(">"));
  const credit = lines.slice(0, end < 0 ? lines.length : end);
  const problems = [];
  if (!credit[0]?.startsWith(README_CREDIT[0])) {
    problems.push(`README.md no longer opens with the fork's credit: ${README_CREDIT[0]}`);
  }
  if (!credit.includes(README_CREDIT[1])) {
    problems.push(`README.md's credit lost its sentence: ${README_CREDIT[1]}`);
  }
  let section = "";
  for (let i = credit.length; i < lines.length; i++) {
    const heading = /^## (.+)$/.exec(lines[i]);
    if (heading) section = heading[1];
    let rest = lines[i];
    for (const entry of README_ALLOWED) {
      const [where, pattern] = entry;
      if (where !== section || !pattern.test(rest)) continue;
      used.add(entry);
      rest = rest.replace(pattern, "");
    }
    const back = /codeden|\b4317\b/i.exec(rest);
    if (back) {
      problems.push(
        `README.md:${i + 1} says \`${back[0]}\` (section "${section || "the top"}"): ${lines[i].trim().slice(0, 160)}`,
      );
    }
  }
  return problems;
}

/**
 * True when every line written as a help line (two spaces, upstream's command, a word) stands
 * inside `HELP = named(`…`)`, the one text `named()` rewrites: the ALLOWED entry for those lines
 * must not excuse one anywhere else in the file.
 */
function helpLinesOnlyInHelp(code) {
  const start = code.indexOf("export const HELP = named(`");
  const end = start < 0 ? -1 : code.indexOf("`);", start);
  if (start < 0 || end < 0) return false;
  const outside = code.slice(0, start) + code.slice(end);
  return !/^ {2}codeden (?=[a-z[])/m.test(outside);
}
helpLinesOnlyInHelp.say =
  "every help line (`  codeden <word>`) inside `HELP = named(...)`, none before or after it";

/** True when the set of variables the path rules know is the one the fork's readings are for. */
function ambientNames(code) {
  const set = /const AMBIENT = new Set\(\[([^\]]*)\]\)/.exec(code)?.[1] ?? "";
  const names = [...set.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  const want = ["CODEDEN_HOME", "HOME", "PWD", "TEMP", "TMP", "TMPDIR", "ps:home", "ps:pwd"];
  return (
    JSON.stringify(names) === JSON.stringify(want) &&
    code.includes("const ambient = (name: string): boolean => AMBIENT.has(name);")
  );
}
ambientNames.say =
  "`AMBIENT` holding HOME, PWD, TMPDIR, TEMP, TMP, CODEDEN_HOME, ps:home and ps:pwd, read through `ambient()`";

/** A check that the file's code holds `text` exactly as written (no pattern to escape). */
function holds(text) {
  const check = (code) => code.includes(text);
  check.say = `\`${text}\``;
  return check;
}

/** A check that the file's code no longer holds `text` (the form the fork replaced). */
function lacks(text) {
  const check = (code) => !code.includes(text);
  check.say = `the fork's form in place of \`${text}\``;
  return check;
}

/** True when every `define` block of a bundler config spreads the version and the channel. */
function bothDefinesInEveryBundle(code) {
  const count = (pattern) => code.match(pattern)?.length ?? 0;
  const blocks = count(/\bdefine: \{/g);
  return (
    blocks > 0 &&
    count(/\.\.\.hardenVersionDefine\(\)/g) === blocks &&
    count(/\.\.\.hardenChannelDefine\(\)/g) === blocks
  );
}
bothDefinesInEveryBundle.say =
  "`...hardenVersionDefine()` and `...hardenChannelDefine()` in every `define` block (one per bundle)";

/**
 * True when the file names the product through `HARDEN_PRODUCT_NAME` and nowhere as the fixed
 * text `CodeDen`. For the files whose every mention of the product is the thing being updated
 * (the update banner, "What's new", the update command): a new message upstream adds there
 * with its own name fails too.
 */
function productNameOnlyByConstant(code) {
  return /(?<![\w$])HARDEN_PRODUCT_NAME(?![\w$])/.test(code) && !/\bCodeDen\b/.test(code);
}
productNameOnlyByConstant.say =
  "the product's name read from `HARDEN_PRODUCT_NAME` in every message (and no fixed `CodeDen` in the file's code)";

/** True when the start-up text of `index.html`, if the page has one, names this product, not upstream. */
function startupTextNamesTheProduct(code) {
  const text = code.match(/<main id="startup-fallback">[\s\S]*?<\/main>/)?.[0];
  return text === undefined || (text.includes("CodeHarden") && !/\bCodeDen\b/.test(text));
}
startupTextNamesTheProduct.say =
  'the product\'s name as written (`CodeHarden`, which the build replaces) in the start-up text `<main id="startup-fallback">`, and no `CodeDen` there';

/** True when the window's and the notifications' icon are both the product's own. */
function bothWindowIconsAreTheForks(code) {
  return (
    code.match(/icon: this\.asset\("harden\/icon\.png"\)/g)?.length === 2 &&
    !/this\.asset\("icon\.png"\)/.test(code)
  );
}
bothWindowIconsAreTheForks.say =
  '`icon: this.asset("harden/icon.png")` for the window and for notifications (and no `this.asset("icon.png")`, upstream\'s icon)';

/**
 * The vision opens with the fork's own sentence: the file's first line, or the first line of
 * text under its `# Vision` heading (the vision editor's format). Further down doesn't count:
 * upstream's text with the fork's sentence somewhere below it is still upstream's vision.
 */
function visionOpensWithTheForksSentence(text) {
  return /^(?:# Vision[ \t]*\r?\n\s*)?CodeHarden is a hardened fork/.test(text);
}
visionOpensWithTheForksSentence.say =
  "`CodeHarden is a hardened fork` as its first line, or as the first line under its `# Vision` heading";

/** A needed name or pattern as a reader would look for it in the file. */
const say = (need) =>
  typeof need === "string"
    ? need
    : typeof need === "function"
      ? need.say
      : `\`${need.source
          .replace(/^\^ \{2\}/, "")
          .replace(/\$$/, "")
          .replace(/\\(.)/g, "$1")}\``;

/** What a call site lost, in words, or null when it is as the fork left it. */
function callSiteProblem([file, what, ...needs], text) {
  if (text === null) {
    return `${file} is gone.\n    The fork changed it for: ${what}. Upstream moved, renamed or removed the file (or a conflict resolution dropped it). Find where that logic lives now, re-apply the fork's change there (it must end up reading ${needs.map(say).join(", ")}), and point this entry of CALL_SITES at the new file.`;
  }
  const code = codeLines(file, text).join("\n");
  const missing = needs.filter((need) =>
    typeof need === "string"
      ? !new RegExp(`(?<![\\w$])${need}(?![\\w$])`).test(code)
      : typeof need === "function"
        ? !need(code)
        : !need.test(code),
  );
  if (missing.length === 0) return null;
  return `${file} no longer has ${missing.map(say).join(", ")}.\n    The fork changed it for: ${what}. A merge took upstream's side here, or upstream rewrote this code: look at the file's history (git log -p -- ${file}), put the fork's change back, and check what the code uses in its place (often upstream's fixed value).`;
}

function trackedFiles() {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", env });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean);
}

const read = (file) =>
  existsSync(`${ROOT}/${file}`) ? readFileSync(`${ROOT}/${file}`, "utf8") : null;
const D = "$";
const TICK = "`";
const rulesHit = (file, text) => [...new Set(scan(file, text).map((hit) => hit.rule.id))];

describe("upstream's identity does not come back into product code", () => {
  it("no product file uses an upstream identity value outside the allowed list", () => {
    const used = new Set();
    const files = trackedFiles().filter(inScope);
    expect(
      files.length,
      "the scan found almost no files: the source folders moved",
    ).toBeGreaterThan(500);
    const allowed = [...ALLOWED, ...ALLOWED_ON_ARRIVAL];
    const hits = files.flatMap((file) => scan(file, read(file) ?? "", used, allowed));
    expect(hits.length, hitReport(hits)).toBe(0);

    const stale = staleEntries([...ALLOWED, ...arrivedAllowances(read)], used);
    expect(
      stale.length,
      `\n\nThese ALLOWED entries match nothing any more: upstream changed or removed the text. Remove each entry, or correct it if the same text only moved or changed shape.\n\n${stale.join("\n\n")}\n`,
    ).toBe(0);
  });

  it("scans what ships and builds the product, not tests or docs", () => {
    for (const file of [
      "apps/server/src/services/updates/new-check.ts",
      "apps/desktop/electron-builder.config.mjs",
      "apps/desktop/scripts/package.mjs",
      "apps/web/vite.config.ts",
      "apps/cli/package.json",
      "packages/contracts/src/harden-channel.ts",
      "apps/web/index.html",
    ]) {
      expect(inScope(file), file).toBe(true);
    }
    for (const file of [
      "apps/server/test/updates.test.ts",
      "apps/web/e2e/update.spec.ts",
      "docs/DESIGN.md",
      "CHANGELOG.md",
      "README.md",
      "scripts/harden/release.sh",
      "apps/web/vitest.config.ts",
    ]) {
      expect(inScope(file), file).toBe(false);
    }
  });

  // What an upstream merge could bring back, run through the same scanner.
  // biome-ignore format: one case per line
  it.each([
    ["the home folder in the server's paths", "apps/server/src/paths.ts", '  return join(homedir(), ".codeden");', "home-folder"],
    ["the fixed package name in the update code", "apps/server/src/services/updates/app-dir.ts", 'export const PACKAGE_NAME = "codeden";', "bare-name"],
    ["a new file that asks the registry for upstream's package", "apps/server/src/services/updates/new-check.ts", 'const res = await fetch("https://registry.npmjs.org/codeden/latest");', "npm-package"],
    ["an install command for upstream's package", "apps/server/src/services/updates/service.ts", "const manual = `npm i -g codeden@latest`;", "npm-package"],
    ["a new default port", "apps/cli/src/network-command.ts", "const DEFAULT_PORT = 4317;", "default-port"],
    ["a port fallback in a new file", "apps/desktop/src/main/new-port.ts", "const port = Number(env.PORT ?? 4317);", "default-port"],
    ["the app id in the electron-builder config", "apps/desktop/electron-builder.config.mjs", '  appId: "dev.codeden.app",', "app-id"],
    ["the product name in the electron-builder config", "apps/desktop/electron-builder.config.mjs", '  productName: "CodeDen",', "app-name"],
    ["an installer named after upstream", "apps/desktop/electron-builder.config.mjs", `    artifactName: "CodeDen-Setup-${D}{version}.${D}{ext}",`, "app-name"],
    ["the update feed of upstream's repository", "apps/desktop/electron-builder.config.mjs", '  publish: [{ provider: "github", owner: "leonvanzyl", repo: "codeden" }],', "repository"],
    ["the app's name in the desktop entry", "apps/desktop/src/main/main.ts", 'app.setName("CodeDen");', "app-name"],
    ["upstream's releases page", "apps/server/src/services/updates/desktop.ts", 'export const DESKTOP_RELEASES_URL = "https://github.com/leonvanzyl/codeden/releases/latest";', "repository"],
    ["the projects folder", "apps/server/src/services/container.ts", '    projectsDir: opts.projectsDir ?? join(userHome, "codeden-projects"),', "projects-folder"],
    ["the keychain service", "apps/server/src/services/secrets.ts", '    private readonly service = "codeden",', "bare-name"],
    ["the page title in the web app's index.html", "apps/web/index.html", "    <title>CodeDen</title>", "app-name"],
    ["the home-screen title in index.html", "apps/web/index.html", '    <meta name="apple-mobile-web-app-title" content="CodeDen" />', "app-name"],
    ["the installed web app's name in the manifest", "apps/web/public/manifest.webmanifest", '  "short_name": "CodeDen",', "app-name"],
    ["the tab title constant", "apps/web/src/lib/attention/title.ts", 'export const APP_TITLE = "CodeDen";', "app-name"],
    ["the title of a page the server writes", "apps/server/src/security.ts", "const PAGE = `<!doctype html><title>CodeDen</title>`;", "app-name"],
    ["the sandbox image's name", "apps/server/src/execution/docker/args.ts", `  return ${TICK}codeden-runner:${D}{version}${TICK};`, "sandbox-names"],
    ["a sandbox label", "apps/server/src/execution/docker/args.ts", '  install: "codeden.install",', "sandbox-names"],
    ["a label filter written by hand", "apps/server/src/execution/new-sweep.ts", 'const filter = ["--filter", "label=codeden.install"];', "sandbox-names"],
    ["the sandbox container's name", "apps/server/src/execution/docker/backend.ts", `  return ${TICK}codeden-${D}{recordId}${TICK};`, "sandbox-names"],
    ["the link scheme", "packages/contracts/src/desktop.ts", 'export const DEEP_LINK_SCHEME = "codeden";', "bare-name"],
    ["a link built by hand", "apps/web/src/lib/new-links.ts", `const link = ${TICK}codeden://session/${D}{id}${TICK};`, "link-scheme"],
    ["the home folder in a file that also names the project folder", "apps/server/src/services/automations/sources.ts", 'const dir = join(homedir(), ".codeden", "automations");', "home-folder"],
    ["a value after a string that looks like a comment start", "apps/server/src/new.ts", 'const hint = "Use /* to start a comment";\nconst port = 4317;', "default-port"],
    ["a value after a URL and before a real comment", "apps/server/src/new.ts", 'const url = "https://registry.npmjs.org/codeden"; // the package', "npm-package"],
    ["a message that tells people to run upstream's command", "apps/cli/src/network-command.ts", 'console.error("Run: codeden password");', "command-in-text"],
    ["a usage line", "apps/cli/src/new-command.ts", `const USAGE = ${TICK}Usage: codeden sync [--all]${TICK};`, "command-in-text"],
    ["an option after the command", "apps/cli/src/commands.ts", `console.error(${TICK}Port ${D}{port} is in use. Try: codeden --port ${D}{port + 1}${TICK});`, "command-in-text"],
    ["a command in a hint of the web UI", "apps/web/src/components/settings/sections-network.tsx", '            <code className="font-mono">codeden network origin add https://&lt;host&gt;</code> on', "command-in-text"],
    ["a command in a provider's error message", "packages/providers/src/claude/sdk/load.ts", '"use Settings > First-run setup, or run `codeden doctor --install`.",', "command-in-text"],
    ["a help line outside the help that is renamed", "apps/cli/src/new-help.ts", `const MORE = ${TICK}\n  codeden sync           Fetch upstream${TICK};`, "command-in-text"],
    ["a command in the help's own file but not a help line", "apps/cli/src/args.ts", 'const hint = "Run: codeden doctor";', "command-in-text"],
    ["a new message next to the runner's log prefix", "apps/runner/src/main.ts", 'console.error("codeden runner: stopped. Start it again with: codeden --home x");', "command-in-text"],
    ["an upstream value next to an allowed one", "apps/server/src/services/sessions/handoff.ts", '  send({ from: "codeden", service: "codeden" });', "bare-name"],
  ])("fails on %s", (_name, file, line, rule) => {
    expect(inScope(file), `${file} must be scanned`).toBe(true);
    expect(rulesHit(file, `import { x } from "y";\n${line}\n`)).toContain(rule);
  });

  it("leaves comments, allowed text and the fork's own values alone", () => {
    // biome-ignore format: one case per line
    const quiet = [
      [
        "apps/server/src/paths.ts",
        "/** The home, `~/.codeden` upstream. */\n// codeden://x, port 4317\n  return join(homedir(), HARDEN_HOME_DIRNAME);",
      ],
      ["apps/server/src/services/sessions/handoff.ts", '  send({ from: "codeden" });'],
      [
        "apps/runner/src/workspace/project-config.ts",
        'export const PROJECT_CONFIG_PATH = ".codeden/project.json";',
      ],
      [
        "apps/desktop/src/main/main.ts",
        'app.setName(HARDEN_PRODUCT_NAME);\nimport { x } from "@codeden/contracts";\nconst home = env.CODEDEN_HOME;',
      ],
      [
        "apps/server/src/new.ts",
        'const branch = "codeden/fix-1"; const port = 4417; const tmp = "codeden-x"; const n = 14317;',
      ],
      // The word where it is not the command: the MCP server and its tools, the folder in a
      // repository, a branch, a package, a variable, the comment marker, the product's name.
      [
        "apps/server/src/new.ts",
        [
          'const tool = "mcp__codeden__finish to end, mcp__codeden__ask_user to ask";',
          'const note = "Read .codeden/project.json first";',
          "const branch = `codeden/$" + "{slug} is the branch`;",
          'import { y } from "@codeden/contracts";',
          'const home = env.CODEDEN_HOME ?? "set CODEDEN_HOME to a folder";',
          'const marker = "<!-- codeden -->";',
          'const log = `[codeden] $' + '{message}`; const dir = "codeden-cli-net-";',
          'const text = "CodeDen is running. Open CodeDen on your phone";',
        ].join("\n"),
      ],
      // The fork's own command, and the places the upstream word stays (see ALLOWED).
      ["apps/cli/src/network-command.ts", "console.error(`Run: $" + "{HARDEN_COMMAND} password`);"],
      ["apps/cli/src/network-command.ts", 'console.error("Run: codeharden password");'],
      ["apps/cli/src/args.ts", "export const HELP = named(`x\n\nUsage:\n  codeden [options]      Start\n  codeden doctor         Check\n`);"],
      ["apps/runner/src/link/runner-link.ts", "opts.stderr.write(`codeden runner-link: $" + "{message}\\n`);"],
    ];
    for (const [file, text] of quiet) expect(scan(file, text), file).toEqual([]);
  });

  it("an entry that names two paths holds on either, and one that matches nothing is stale", () => {
    const before = "packages/x/src/session.ts";
    const after = "packages/x/src/session-open.ts";
    const line = 'const KEY = "codeden";';
    const moved = () => [allowedEntry([[before, after], /KEY = "codeden"/, "a stored key"])];
    // Before the sync the line is in the old file, after it in the new one: used either way.
    for (const file of [before, after]) {
      const allowed = moved();
      const used = new Set();
      expect(scan(file, line, used, allowed), file).toEqual([]);
      expect(staleEntries(allowed, used), file).toEqual([]);
    }
    // Both files on the way (a merge in progress) is one use, not a problem.
    const allowed = moved();
    const used = new Set();
    expect([before, after].flatMap((file) => scan(file, line, used, allowed))).toEqual([]);
    expect(staleEntries(allowed, used)).toEqual([]);
    // Only the named paths and only the entry's text: a third file, or another value in a
    // named one, is still a hit.
    expect(scan("packages/x/src/other.ts", line, new Set(), moved())).toHaveLength(1);
    expect(scan(after, 'const service = "codeden";', new Set(), moved())).toHaveLength(1);
    // The line is in neither file: the entry is stale and the report names both paths.
    const unused = new Set();
    expect(scan(before, "const KEY = HARDEN_APP_SLUG;", unused, allowed)).toEqual([]);
    expect(staleEntries(allowed, unused)).toEqual([
      `${before} | ${after}: KEY = "codeden"\n    (a stored key)`,
    ]);
    // A list may hold patterns too.
    const mixed = [allowedEntry([[/^packages\/x\/src\/a-/, before], /KEY = "codeden"/, "a key"])];
    const viaPattern = new Set();
    expect(scan("packages/x/src/a-1.ts", line, viaPattern, mixed)).toEqual([]);
    expect(staleEntries(mixed, viaPattern)).toEqual([]);
  });
});

describe("the fork's call sites are still there", () => {
  it("every file the fork redirected still reads the fork's channel", () => {
    const problems = CALL_SITES.map((site) => callSiteProblem(site, read(site[0]))).filter(Boolean);
    expect(
      problems.length,
      `\n\nThe fork's change is missing in ${problems.length} place(s). Until it is back, that part of the product uses upstream's value.\n\n${problems.join("\n\n")}\n`,
    ).toBe(0);
  });

  it("every call site an arrived sync brings has the fork's change", () => {
    const problems = arrivalProblems(
      [...CALL_SITES_ON_ARRIVAL, ...GUARD_CALL_SITES_ON_ARRIVAL],
      read,
    );
    expect(
      problems.length,
      `\n\nThe fork's change is missing in ${problems.length} place(s) that came with a sync. Put it into the sync's merge (and list it in the sync's pull request).\n\n${problems.join("\n\n")}\n`,
    ).toBe(0);
  });

  it("checks a call site that comes with a sync only once that sync is there", () => {
    // Rows shaped like CALL_SITES_ON_ARRIVAL's (these two were upstream 0.13's, #204).
    const tree = (files) => (file) => files[file] ?? null;

    // In a file the sync adds: nothing to check until it is there, then the fork's change.
    const boot = [
      "apps/desktop/src/main/boot-page.ts",
      "apps/desktop/src/main/boot-page.ts",
      "the product's name in the desktop window's loading page",
      productNameOnlyByConstant,
    ];
    const upstreams = [
      "export function bootPage(dark: boolean): string {",
      "  return `<title>CodeDen</title><p>Starting CodeDen…</p>`;",
      "}",
    ].join("\n");
    expect(arrivalProblems([boot], tree({}))).toEqual([]);
    expect(arrivalProblems([boot], tree({ [boot[0]]: upstreams }))[0]).toMatch(
      /boot-page\.ts no longer has/,
    );
    const forks = [
      'import { HARDEN_PRODUCT_NAME } from "@codeden/contracts";',
      "export function bootPage(dark: boolean): string {",
      `  return ${TICK}<title>${D}{HARDEN_PRODUCT_NAME}</title><p>Starting ${D}{HARDEN_PRODUCT_NAME}…</p>${TICK};`,
      "}",
    ].join("\n");
    expect(arrivalProblems([boot], tree({ [boot[0]]: forks }))).toEqual([]);

    // In a file `harden` already has: unchecked until another file of the sync arrives.
    const container = [
      "apps/server/src/services/preview/preview.ts",
      "apps/server/src/services/container.ts",
      "the factory's app preview stays off until turned on",
      holds(
        'import { hardenFactoryCheckout, hardenFactoryPreviews } from "../harden/factory-preview";',
      ),
      holds("hardenFactoryPreviews("),
      holds("hardenFactoryCheckout(new Checkout("),
    ];
    const today = "const previews = null;";
    expect(arrivalProblems([container], tree({ [container[1]]: today }))).toEqual([]);
    const unguarded = "const previews = new FactoryPreviews(projects, new Checkout(home, exec));";
    const arrived = { [container[0]]: "export class FactoryPreviews {}" };
    expect(
      arrivalProblems([container], tree({ ...arrived, [container[1]]: unguarded }))[0],
    ).toMatch(/container\.ts no longer has/);
    const guarded = [
      'import { hardenFactoryCheckout, hardenFactoryPreviews } from "../harden/factory-preview";',
      "const previews = hardenFactoryPreviews(",
      "  new FactoryPreviews(projects, hardenFactoryCheckout(new Checkout(home, exec), own)),",
      "  own,",
      ");",
    ].join("\n");
    expect(arrivalProblems([container], tree({ ...arrived, [container[1]]: guarded }))).toEqual([]);
  });

  it("counts an allowance for code a sync brings as stale only once that sync is there", () => {
    // An entry shaped like ALLOWED_ON_ARRIVAL's (this one was upstream 0.13's, #204).
    const box = {
      arrives: "apps/server/src/execution/upstash.ts",
      ...allowedEntry([
        "apps/server/src/execution/box-backups.ts",
        /"-c", script, "codeden",/,
        `the name a Box's shell gives its script; ${BOX_OFF}`,
      ]),
    };
    const used = new Set();
    // Before the sync its code isn't there: it isn't among the entries that can be stale.
    expect(arrivedAllowances(() => null, [box])).toEqual([]);
    expect(arrivedAllowances(() => "", [box])).toEqual([box]);
    // Once its code is there, it exempts its text, and an unused one is stale.
    const line = '      argv: ["bash", "-c", script, "codeden", ...args],';
    expect(scan(box.file, line, used, [box])).toEqual([]);
    expect(staleEntries([box], used)).toEqual([]);
    expect(staleEntries([box], new Set())).toHaveLength(1);
    // Without an allowance the line is a hit.
    expect(scan(box.file, line, new Set(), [])).not.toEqual([]);
  });

  it("fails when a call site loses the fork's symbol or the file is gone", () => {
    const paths = CALL_SITES.find(([file]) => file === "apps/server/src/paths.ts");
    const reverted = (read(paths[0]) ?? "").replace(
      "join(homedir(), HARDEN_HOME_DIRNAME)",
      'join(homedir(), ".codeden")',
    );
    expect(callSiteProblem(paths, reverted)).toMatch(
      /paths\.ts no longer has .*HARDEN_HOME_DIRNAME/,
    );
    expect(rulesHit(paths[0], reverted)).toEqual(["home-folder"]);
    // A mention in a comment is not a use.
    expect(
      callSiteProblem(
        ["apps/x/src/a.ts", "x", "HARDEN_COMMAND"],
        "// HARDEN_COMMAND\nconst a = 1;",
      ),
    ).toMatch(/no longer has HARDEN_COMMAND/);
    expect(callSiteProblem(paths, null)).toMatch(
      /paths\.ts is gone[\s\S]*Find where that logic lives now/,
    );
    // One bundle of three losing its defines is a loss.
    const bundles = CALL_SITES.find(([file]) => file === "apps/desktop/tsdown.config.ts");
    const oneLost = (read(bundles[0]) ?? "").replace(
      "{ ...hardenVersionDefine(), ...hardenChannelDefine() }",
      "{}",
    );
    expect(callSiteProblem(bundles, oneLost)).toMatch(/in every `define` block/);
    const config = CALL_SITES.find(([file]) => file === "apps/desktop/electron-builder.config.mjs");
    const upstreamConfig = (read(config[0]) ?? "").replace(
      /^ {2}appId,$/m,
      '  appId: "dev.codeden.app",',
    );
    expect(callSiteProblem(config, upstreamConfig)).toMatch(
      /electron-builder\.config\.mjs no longer has/,
    );
  });

  it("fails when the logo or an icon goes back to upstream's", () => {
    const site = (file) => CALL_SITES.find(([path]) => path === file);
    const text = (file) => read(file) ?? "";
    // Upstream's logo component: its own path, drawn in the theme's accent.
    const logo = site("apps/web/src/components/shell/logo.tsx");
    expect(callSiteProblem(logo, text(logo[0]))).toBeNull();
    expect(
      callSiteProblem(
        logo,
        'const MARK_PATH = "M15.04 5.78L10.7 5.78Z";\nexport function Logo() {\n  return <path d={MARK_PATH} className="fill-primary" />;\n}\n',
      ),
    ).toMatch(/logo\.tsx no longer has HARDEN_MARK/);
    // The name beside it as plain text again.
    const sidebar = site("apps/web/src/components/shell/sidebar/sidebar.tsx");
    const plain = text(sidebar[0]).replace(/<Wordmark className=[^>]*\/>/, "<span>CodeDen</span>");
    expect(callSiteProblem(sidebar, plain)).toMatch(/sidebar\.tsx no longer has/);
    // The packaged app without its own icon falls back to upstream's build/icon.png.
    const config = site("apps/desktop/electron-builder.config.mjs");
    const noIcon = text(config[0]).replace('    icon: "build/harden/icon.icns",\n', "");
    expect(callSiteProblem(config, noIcon)).toMatch(/no longer has .*icon\.icns/);
    // One of the two window icons, and the tray, back on upstream's files.
    const app = site("apps/desktop/src/main/desktop-app.ts");
    const oneBack = text(app[0]).replace('this.asset("harden/icon.png")', 'this.asset("icon.png")');
    expect(callSiteProblem(app, oneBack)).toMatch(/for the window and for notifications/);
    const tray = text(app[0]).replace(
      '"harden/trayTemplate.png" : "harden/tray.png"',
      '"trayTemplate.png" : "tray.png"',
    );
    expect(callSiteProblem(app, tray)).toMatch(/desktop-app\.ts no longer has/);
    // The build step that swaps the page's and the manifest's icons.
    const identity = site("scripts/harden/web-identity.mjs");
    const noSwap = text(identity[0]).replaceAll("brandedHtml", "sameHtml");
    expect(callSiteProblem(identity, noSwap)).toMatch(/no longer has .*brandedHtml/);
  });

  it("fails when an update message names the product as the fixed CodeDen again", () => {
    const site = (file) => CALL_SITES.find(([path]) => path === file);
    const text = (file) => read(file) ?? "";
    // The banner as upstream writes it: "CodeDen 1.2.3 is available."
    const banner = site("apps/web/src/components/shell/update-banner.tsx");
    expect(callSiteProblem(banner, text(banner[0]))).toBeNull();
    const upstream = text(banner[0]).replace(
      "{HARDEN_PRODUCT_NAME} {view.version} is available.",
      "CodeDen {view.version} is available.",
    );
    expect(upstream).not.toBe(text(banner[0]));
    expect(callSiteProblem(banner, upstream)).toMatch(
      /update-banner\.tsx no longer has the product's name read from `HARDEN_PRODUCT_NAME`/,
    );
    // A new state upstream adds with its own name, the fork's lines untouched.
    const added = `${text(banner[0])}\nconst later = <span>CodeDen is up to date.</span>;\n`;
    expect(callSiteProblem(banner, added)).toMatch(/update-banner\.tsx no longer has/);
    // A mention in a comment or in an identifier is not a message.
    expect(
      productNameOnlyByConstant(
        "// CodeDen upstream\nconst a: CodeDenClient = HARDEN_PRODUCT_NAME;",
      ),
    ).toBe(false);
    expect(productNameOnlyByConstant("const a: CodeDenClient = HARDEN_PRODUCT_NAME;")).toBe(true);
    // The update command's messages and the server's.
    const command = site("apps/cli/src/update-command.ts");
    const fixed = text(command[0]).replace(/`Installing \S+ /, "`Installing CodeDen ");
    expect(fixed).not.toBe(text(command[0]));
    expect(callSiteProblem(command, fixed)).toMatch(/update-command\.ts no longer has/);
    // A source build comparing with upstream's package version again.
    const service = site("apps/server/src/services/updates/service.ts");
    const compared = text(service[0]).replace(
      "hardenUpdateBaseline(this.host.source, current, this.latest)",
      "current",
    );
    expect(compared).not.toBe(text(service[0]));
    expect(callSiteProblem(service, compared)).toMatch(/service\.ts no longer has/);
  });

  it("fails when a default the fork set differently goes back to upstream's", () => {
    const site = (file) => CALL_SITES.find(([path]) => path === file);
    const text = (file) => read(file) ?? "";
    // The settings schema as upstream writes it: the switch on by default.
    const settings = site("packages/contracts/src/settings.ts");
    expect(callSiteProblem(settings, text(settings[0]))).toBeNull();
    const upstream = text(settings[0]).replace(
      "autoSwitchOnLimit: z.boolean().default(HARDEN_AUTO_SWITCH_ON_LIMIT_DEFAULT),",
      "autoSwitchOnLimit: z.boolean().default(true),",
    );
    expect(upstream).not.toBe(text(settings[0]));
    expect(callSiteProblem(settings, upstream)).toMatch(
      /settings\.ts no longer has `autoSwitchOnLimit: z\.boolean\(\)\.default\(HARDEN_AUTO_SWITCH_ON_LIMIT_DEFAULT\),`/,
    );
    // The import alone is not the default.
    expect(upstream).toMatch(/import \{ HARDEN_AUTO_SWITCH_ON_LIMIT_DEFAULT \}/);
    // The fork's constant flipped to on.
    const defaults = site("packages/contracts/src/harden-defaults.ts");
    expect(callSiteProblem(defaults, text(defaults[0]))).toBeNull();
    const on = text(defaults[0]).replace(
      "HARDEN_AUTO_SWITCH_ON_LIMIT_DEFAULT = false;",
      "HARDEN_AUTO_SWITCH_ON_LIMIT_DEFAULT = true;",
    );
    expect(on).not.toBe(text(defaults[0]));
    expect(callSiteProblem(defaults, on)).toMatch(/harden-defaults\.ts no longer has/);
    expect(callSiteProblem(defaults, null)).toMatch(/harden-defaults\.ts is gone/);
  });

  it("fails when a message names upstream's command again, or the help is no longer renamed", () => {
    const site = (file) => CALL_SITES.find(([path]) => path === file);
    const text = (file) => read(file) ?? "";
    // The network command as upstream writes it.
    const network = site("apps/cli/src/network-command.ts");
    expect(callSiteProblem(network, text(network[0]))).toBeNull();
    const upstream = text(network[0]).replaceAll("${" + "HARDEN_COMMAND}", "codeden");
    expect(upstream).not.toBe(text(network[0]));
    expect(callSiteProblem(network, upstream)).toMatch(/network-command\.ts no longer has/);
    expect(rulesHit(network[0], upstream)).toEqual(["command-in-text"]);
    // The help without `named()`: its lines are allowed text, so only the call site can tell.
    const args = site("apps/cli/src/args.ts");
    expect(callSiteProblem(args, text(args[0]))).toBeNull();
    const bare = text(args[0]).replace("export const HELP = named(`", "export const HELP = (`");
    expect(bare).not.toBe(text(args[0]));
    expect(rulesHit(args[0], bare)).toEqual([]);
    expect(callSiteProblem(args, bare)).toMatch(/args\.ts no longer has/);
    // A line shaped like a help line in another text of that file: the allowance for the help's
    // lines lets it through the scan, so the call site speaks.
    const elsewhere = `${text(args[0])}\nexport const MORE = \`\n  codeden sync           Fetch\n\`;\n`;
    expect(rulesHit(args[0], elsewhere)).toEqual([]);
    expect(callSiteProblem(args, elsewhere)).toMatch(/none before or after it/);
    // The hint in Settings.
    const hint = site("apps/web/src/components/settings/sections-network.tsx");
    const plain = text(hint[0]).replace(
      "{HARDEN_COMMAND} network origin",
      "codeden network origin",
    );
    expect(plain).not.toBe(text(hint[0]));
    expect(callSiteProblem(hint, plain)).toMatch(/sections-network\.tsx no longer has/);
    expect(rulesHit(hint[0], plain)).toEqual(["command-in-text"]);
  });

  it("fails when a fix the fork carries in upstream's file is merged away", () => {
    const site = (file) => CALL_SITES.find(([path]) => path === file);
    const text = (file) => read(file) ?? "";
    // [file, the fork's line, the line as upstream has it]
    // biome-ignore format: one case per line
    const cases = [
      ["packages/providers/src/policy/risk.ts", "  if (command.length > MAX_COMMAND_CHARS) return TOO_LONG;\n", ""],
      ["packages/providers/src/policy/inline-code.ts", "quotedSpans(read, QUOTES)", "read.matchAll(LITERAL)"],
      ["packages/providers/src/policy/risk.ts", "return freshPass(() => classifyWithin(command, given), TOO_INVOLVED);", "return classifyWithin(command, given);"],
      ["packages/providers/src/policy/variables.ts", "    if (how.keepAmbient) return;\n", ""],
      ["packages/providers/src/policy/variables.ts", "how.every && copies.length > 1 ? copies : [copies[0] ?? cmd]", "[copies[0] ?? cmd]"],
      ["packages/providers/src/policy/variables.ts", '"TMPDIR",', ""],
      ["packages/providers/src/policy/variables.ts", ":?-[^{}]*\\}/g", ":?-[^}]*\\}/g"],
      ["packages/providers/src/policy/shell-readings.ts", "variableReadings(() => groupInputs(parseShell(src, dialect, mode)), scope)", "resolveVariables(groupInputs(parseShell(src, dialect, mode)), new Map(scope))"],
      ["packages/providers/src/policy/shell-readings.ts", "  spend(src.length * modes.length);\n", ""],
      ["packages/providers/src/policy/read-only.ts", "if (command.length > MAX_COMMAND_CHARS) {", "if (false) {"],
      ["packages/providers/src/policy/read-only.ts", "const simples = hardenReadOnlySplit(command, options, splitCommands, unquoted);", "const simples = splitCommands(command);"],
      ["packages/providers/src/policy/read-only-tools.ts", "return hardenGhApiDenial(args);", "return undefined;"],
      ["packages/providers/src/acp/policy.ts", "return hardenReadOnlyShellAsk(risk) ?? ALLOW;", "return ALLOW;"],
      ["packages/providers/src/policy/read-only-tools.ts", "  const forked = hardenGhCommandDenial(args, group);\n", ""],
      ["packages/providers/src/acp/approvals.ts", "if (hardenRemembers(item, response.decision))", 'if (response.decision === "allow_session")'],
      ["packages/providers/src/acp/approvals.ts", "return hardenPolicyReject(req.options, select, decision.message);", 'return select(req.options, "reject");'],
      ["packages/providers/src/acp/policy.ts", "shell: hardenAcpReadOnlyShell(),", 'shell: "any",'],
      ["packages/providers/src/cursor/adapter.ts", "followUpPolicyDenial: true,", ""],
      ["packages/providers/src/opencode/approvals.ts", "if (hardenRemembers(item, response.decision))", 'if (response.decision === "allow_session")'],
      ["packages/providers/src/opencode/policy.ts", "return hardenReadOnlyShellAsk(risk) ?? ALLOW;", "return ALLOW;"],
      ["packages/providers/src/policy/wildcard.ts", 'body: wildcardClassBody(body) });', "body });"],
      ["packages/providers/src/policy/workdir.ts", "line.length <= MAX_COMMAND_CHARS && readsOnly(", "readsOnly("],
      ["packages/providers/src/policy/paths.ts", "\\{[^{}]*\\}/.test(raw)", "\\{[^}]*\\}/.test(raw)"],
      ["packages/providers/src/policy/inline-code.ts", "if (!WRITES.test(code) && !opensToWrite(code)) return [];", "if (!WRITES.test(code)) return [];"],
      ["packages/providers/src/policy/locations.ts", "return refused ? [moved, ctx] : [moved];", "return [moved];"],
      ["packages/providers/src/policy/locations.ts", ' && shell !== "powershell"', ""],
      ["packages/providers/src/policy/copies.ts", 'if (/^-[a-su-zA-RT-Z]*S$/.test(arg) || arg === "--suffix") {', "if (false) {"],
      ["apps/server/src/services/factory/hold.ts", 'if (by === "pm" && issue.labels.includes(FACTORY_HOLD_LABEL) && !own) {', "if (false) {"],
      ["apps/server/src/services/factory/hold.ts", 'held.some((h) => h.issueNumber === issue.number && h.by === "pm")', "held.some((h) => h.issueNumber === issue.number)"],
      ["apps/server/src/mcp/tools/pm/github.ts", "if (named.some((label) => label.trim().toLowerCase() === FACTORY_HOLD_LABEL)) {", "if (false) {"],
      ["packages/providers/src/policy/variables.ts", "mktemp(?: -d)?(?: ([\\w.-]+))?", "mktemp(?: -d)?(?: [\\w.-]*X{3,}[\\w.-]*)?"],
      ["packages/providers/src/policy/variables.ts", "\\{[^}]|", "\\{[^}]+\\}|"],
      ["packages/providers/src/policy/copies.ts", "[a-su-zA-RT-Z]", "[a-su-zA-Z]"],
      ["packages/providers/src/policy/shell-readings.ts", "(win && escapes) || ansiC ?", "win && escapes ?"],
      ["packages/providers/src/policy/locations.ts", "if (cmdSwitch && i === 0", "if (i === 0"],
      ["packages/providers/src/policy/paths.ts", "comparedName(isWin(ctx) ? p.resolve(s).toLowerCase() : p.resolve(s), ctx)", "isWin(ctx) ? p.resolve(s).toLowerCase() : p.resolve(s)"],
      ["packages/providers/src/policy/codeden-home.ts", "  if (asTheFileSystemNames(target, ctx, touchesCodedenHome)) return true;\n", ""],
      ["packages/providers/src/policy/codeden-home.ts", "comparedName(resolveAgainst(target, ctx), ctx)", "resolveAgainst(target, ctx)"],
      ["packages/providers/src/policy/codeden-home.ts", "touchesCodedenCredentials)) return true;\n  if (readOnDiskOnly(ctx)) return false;\n", "touchesCodedenCredentials)) return true;\n"],
      ["packages/providers/src/policy/codeden-home.ts", "touchesCodedenHome)) return true;\n  if (readOnDiskOnly(ctx)) return false;\n", "touchesCodedenHome)) return true;\n"],
      ["packages/providers/src/policy/risk.ts", "return bounded(() => previewGuarded(command, given), TOO_INVOLVED, command);", "return previewGuarded(command, given);"],
      ["packages/providers/src/policy/codeden-search.ts", "  const folded = inFoldedForm(ctx, (as) => walkReaches(walk, as));\n", ""],
      ["packages/providers/src/policy/codeden-command.ts", "  return codedenHere(cmd, ctx, feeds) ?? fromMovedFolders(cmd, ctx, feeds, codedenCommand);\n", ""],
      ["packages/providers/src/policy/risk.ts", 'export { classifyGlob, classifyRead, classifyWrite } from "../harden/file-judgements";\nexport { classifyFetch } from "./harden-preview-guard";', 'export { classifyFetch, classifyGlob, classifyRead, classifyWrite } from "./targets";'],
      ["packages/providers/src/claude/tools.ts", 'return judgedFile([target ?? "", filter ?? ""], () => grepRisk(target, filter, ctx));', "return grepRisk(target, filter, ctx);"],
      ["packages/providers/src/policy/run-folder.ts", "      budget.folders(out.length);\n", ""],
      ["apps/server/src/services/factory/hold.ts", 'if (by === "pm" && labelled && !own) {', "if (false) {"],
      ["apps/server/src/services/updates/installer.ts", '  "min_release_age",\n', ""],
    ];
    // A file may have more than one entry (the installer has the channel's too): any may speak.
    const problems = (file, code) =>
      CALL_SITES.filter(([path]) => path === file)
        .map((entry) => callSiteProblem(entry, code))
        .filter(Boolean);
    for (const [file, ours, upstream] of cases) {
      expect(problems(file, text(file)), file).toEqual([]);
      const merged = text(file).replace(ours, upstream);
      expect(merged, `${file}: ${ours}`).not.toBe(text(file));
      expect(problems(file, merged).join("\n"), `${file}: ${ours}`).toMatch(/no longer has/);
    }
    expect(callSiteProblem(site("packages/providers/src/policy/harden-scan.ts"), null)).toMatch(
      /harden-scan\.ts is gone/,
    );
  });

  it("fails when the Secure Foundation option's slot disappears from the dialog", () => {
    const slot = CALL_SITES.find(([, what]) => what.startsWith("the Secure Foundation option"));
    const dialog = read(slot[0]) ?? "";
    expect(callSiteProblem(slot, dialog)).toBeNull();
    // Upstream's dialog as a merge would bring it back: the two choices and no slot.
    const upstream = dialog.replace("      <SecureFoundationSlot />\n", "");
    expect(upstream).not.toBe(dialog);
    expect(callSiteProblem(slot, upstream)).toMatch(
      /add-project-dialog\.tsx no longer has `<SecureFoundationSlot \/>`/,
    );
    // The import alone is not the option.
    expect(callSiteProblem(slot, upstream)).not.toBeNull();
    expect(callSiteProblem(slot, null)).toMatch(/add-project-dialog\.tsx is gone/);
    const status = CALL_SITES.find(([, what]) =>
      what.startsWith("the Secure Foundation setup status"),
    );
    const page = read(status[0]) ?? "";
    expect(callSiteProblem(status, page)).toBeNull();
    expect(
      callSiteProblem(status, page.replace(/ *<SecureFoundationStatus [^>]*\/>\n/, "")),
    ).toMatch(/project\.tsx no longer has/);
  });

  it("fails when a dev preview slot or registration disappears", () => {
    const site = (start) => CALL_SITES.find(([, what]) => what.startsWith(start));
    // Each fixture is the real file as a merge that took upstream's side would leave it.
    const cases = [
      [
        "the dev preview bar under",
        "      <DevPreviewBar session={session} />\n",
        /thread-view\.tsx no longer has/,
      ],
      [
        "the dev preview bar on a PM",
        /^ *<DevPreviewPmBar [^\n]*\/>\n/m,
        /role-chat\.tsx no longer has/,
      ],
      [
        "the dev preview section",
        /^ *<DevPreviewProjectSettings [^\n]*\/>\n/m,
        /project\.tsx no longer has/,
      ],
      [
        "the dev preview limits",
        /render: \(\) => <DevPreviewLimitsSettings \/>,?/,
        /settings\.tsx no longer has/,
      ],
      [
        "the web client's dev preview",
        "    devPreview: httpDevPreviewApi(http),\n",
        /http-client\.ts no longer has/,
      ],
      [
        "the dev preview routes",
        '      .route("/dev-preview", devPreviewRoutes(s))\n',
        /api\.ts no longer has/,
      ],
      ["the dev preview service", "devPreview: createDevPreview(", /container\.ts no longer has/],
      [
        "the dev preview starts",
        "      await services.devPreview.stop();\n",
        /server\.ts no longer has `await services/,
      ],
      [
        "the dev preview starts",
        "  services.devPreview.start({ port });\n",
        /server\.ts no longer has `services\.devPreview\.start/,
      ],
      ["exports the dev preview", 'export * from "./dev-preview";\n', /index\.ts no longer has/],
    ];
    for (const [start, slot, problem] of cases) {
      const entry = site(start);
      const ours = read(entry[0]) ?? "";
      expect(callSiteProblem(entry, ours), start).toBeNull();
      const upstream = ours.replace(slot, "");
      expect(upstream, start).not.toBe(ours);
      expect(callSiteProblem(entry, upstream), start).toMatch(problem);
      expect(callSiteProblem(entry, null), start).toMatch(/is gone/);
    }
    // The import alone is not the slot.
    const bar = site("the dev preview bar under");
    expect(
      callSiteProblem(
        bar,
        'import { DevPreviewBar } from "@/components/harden/dev-preview/bar";\n',
      ),
    ).not.toBeNull();
    // The route module must keep its this-computer-only check.
    const routes = site("setting commands and starting previews");
    const module = read(routes[0]) ?? "";
    expect(callSiteProblem(routes, module)).toBeNull();
    expect(callSiteProblem(routes, module.replaceAll("requireLocal", "anyone"))).toMatch(
      /dev-preview\.ts no longer has requireLocal/,
    );
  });

  it("fails when the vision file goes back to upstream's", () => {
    const vision = CALL_SITES.find(([file]) => file === ".codeden/VISION.md");
    const ours = read(vision[0]) ?? "";
    expect(callSiteProblem(vision, ours)).toBeNull();
    const sentence = "CodeHarden is a hardened fork of CodeDen: the same tool.\n";
    const gone = /VISION\.md no longer has `CodeHarden is a hardened fork` as its first line/;
    // The sentence opens the file, or is the first text under the editor's heading.
    expect(callSiteProblem(vision, sentence)).toBeNull();
    expect(callSiteProblem(vision, `# Vision\n\n${sentence}\n- More.\n`)).toBeNull();
    expect(callSiteProblem(vision, `# Vision\n${sentence}`)).toBeNull();
    // A sync resolved to upstream's side: its first line, whatever follows.
    const upstream =
      "CodeDen is the ultimate tool for Agentic Coding.\n- It has support for all major providers.\n";
    expect(callSiteProblem(vision, upstream)).toMatch(gone);
    expect(callSiteProblem(vision, `# Vision\n${upstream}`)).toMatch(gone);
    // Upstream's lines in the editor's format, without the fork's sentence.
    const formatted =
      "# Vision\n- CodeDen is the ultimate tool for Agentic Coding.\n- CodeDen supports agent skills.\n\n## Goals\n- What should this project achieve in the next months?\n";
    expect(callSiteProblem(vision, formatted)).toMatch(gone);
    expect(callSiteProblem(vision, "")).toMatch(gone);
    // The fork's sentence further down is not the fork's vision: it must open the file.
    expect(callSiteProblem(vision, `${upstream}${ours}`)).not.toBeNull();
    expect(callSiteProblem(vision, `${upstream}${sentence}`)).not.toBeNull();
    expect(callSiteProblem(vision, `# Vision\n${upstream}\n${sentence}`)).not.toBeNull();
    expect(callSiteProblem(vision, `# Vision\n\n## Goals\n${sentence}`)).not.toBeNull();
    expect(callSiteProblem(vision, null)).toMatch(/VISION\.md is gone/);
  });
});

describe("upstream changes the owner decided not to take stay out", () => {
  it("no product file has their code, and their own files are not there", () => {
    const problems = notTakenProblems(trackedFiles().filter(inScope), read);
    expect(
      problems.length,
      `\n\nA sync brought back an upstream change the owner decided CodeHarden does not take (docs/harden/UPSTREAM-DEVIATIONS.md, "Upstream changes not taken"). Leave it out in the sync's merge resolution, with anything that builds on it, and name it to the owner.\n\n${problems.join("\n")}\n`,
    ).toBe(0);
  });

  it("finds an entry's code and its own files", () => {
    const tree = (files) => (file) => files[file] ?? null;
    const dialog = "apps/web/src/components/thread/example-dialog.tsx";
    const entries = [{ change: "upstream #1, an example", files: [dialog], code: /"example"/ }];
    const policy = "packages/providers/src/claude/permissions.ts";
    const problems = (files, contents) => notTakenProblems(files, tree(contents), entries);
    expect(problems([policy], { [policy]: 'if (level === "example") return;' })).toEqual([
      expect.stringMatching(/permissions\.ts has upstream #1/),
    ]);
    // A comment that names it is not its code.
    expect(problems([policy], { [policy]: '// The "example" level.\nconst a = 1;' })).toEqual([]);
    expect(problems([], { [dialog]: "export {};" })).toEqual([
      expect.stringMatching(/example-dialog\.tsx exists/),
    ]);
  });
});

describe("the README keeps the fork's wording", () => {
  const ours = read("README.md") ?? "";
  const HOW =
    "\n\nA sync brought upstream's README text back. README conflicts resolve to the fork's wording; carry upstream's content changes over by hand: say CodeHarden where the text means this product, with the fork's command, home, port and links (packages/contracts/src/harden-channel.ts). A mention that really is upstream gets a README_ALLOWED entry with its reason.\n\n";

  it("has the credit on top and names upstream below it only where listed", () => {
    const used = new Set();
    const problems = readmeProblems(ours, used);
    expect(problems.length, `${HOW}${problems.join("\n")}\n`).toBe(0);
    const stale = README_ALLOWED.filter((entry) => !used.has(entry)).map(
      ([section, pattern]) => `${section}: ${pattern}`,
    );
    expect(
      stale.length,
      `\n\nThese README_ALLOWED entries match nothing any more. Remove each, or correct it if the text only changed shape.\n\n${stale.join("\n")}\n`,
    ).toBe(0);
  });

  // biome-ignore format: one case per line
  it.each([
    ["upstream's title", (t) => t.replace("\n# CodeHarden\n", "\n# CodeDen\n"), /says `CodeDen` \(section "the top"\): # CodeDen/],
    ["upstream's command", (t) => t.replace("npx codeharden\n", "npx codeden\n"), /says `codeden`/],
    ["upstream's website badge", (t) => t.replace("](https://codeharden.app)", "](https://www.codeden.app)"), /says `codeden`/],
    ["upstream's home folder", (t) => t.replace("in `~/.codeharden/`.", "in `~/.codeden/`."), /says `codeden` \(section "FAQ"\)/],
    ["upstream's port", (t) => `${t}\nIt listens on port 4317.\n`, /says `4317`/],
    ["a new paragraph of upstream's", (t) => t.replace("## FAQ\n", "## FAQ\n\nCodeDen now does more.\n"), /says `CodeDen` \(section "FAQ"\): CodeDen now does more\./],
    ["an allowed sentence in another section", (t) => t.replace("## FAQ\n", "## FAQ\n\nCodeHarden follows CodeDen: daily.\n"), /says `CodeDen` \(section "FAQ"\)/],
    ["a second mention on an allowed line", (t) => t.replace("CodeHarden follows CodeDen: ", "CodeHarden follows CodeDen: CodeDen is "), /says `CodeDen` \(section "Make your own hardened fork"\)/],
    ["the credit sentence dropped", (t) => t.replace(`${README_CREDIT[1]}\n`, ""), /credit lost its sentence/],
    ["upstream's sentence in the credit again", (t) => t.replace(README_CREDIT[1], "> Everything below is CodeDen's own README."), /credit lost its sentence/],
    ["upstream's whole README", () => "<div align=\"center\">\n\n# CodeDen\n\n</div>\n", /no longer opens with the fork's credit/],
  ])("fails on %s", (_what, change, message) => {
    const changed = change(ours);
    expect(changed).not.toBe(ours);
    expect(readmeProblems(changed).join("\n")).toMatch(message);
  });
});
