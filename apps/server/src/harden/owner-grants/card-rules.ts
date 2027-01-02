import type { ItemOf, OwnerGrantCover } from "@codeden/contracts";
import { isSecretPath } from "@codeden/providers";

/**
 * What an approval card or a question asks for, read from its own text, so a manager answers only
 * what the owner's instruction covers. Reading more into a card than is there only asks for more:
 * an unclear card needs a cover too many, never one too few by its plain words. A script's name
 * hides what it does, so the owner's message always quotes the command.
 */

type Approval = ItemOf<"approval_request">;
type Question = ItemOf<"user_question">;

const CREDENTIAL_WORDS =
  /\b(?:passwords?|passphrases?|passcodes?|credentials?|secrets?|api[ _-]?keys?|private keys?|access tokens?|auth(?:entication)? tokens?|one[- ]time (?:codes?|passwords?)|otp|2fa|keychain|sign(?:ing)?[ -]?in|log(?:ging)?[ -]?in)\b/i;

/**
 * Each entry: patterns that must all be in the card, anywhere. Never one pattern with `.*` between
 * two words, which takes quadratic time on a long card that repeats the first.
 */
type AllOf = readonly RegExp[];
const some = (sets: readonly AllOf[], text: string) =>
  sets.some((all) => all.every((pattern) => pattern.test(text)));

/** A workflow that releases, by the words in its file's or its own name. */
const RELEASE_WORKFLOW = /release|publish|installers|desktop/i;
/**
 * The card names no workflow: not CI, CodeQL or a workflow file. A run's number doesn't say whose
 * run it is, so the name comes from the card's own text (`npm ci` is no name).
 */
const NO_OTHER_WORKFLOW =
  /^(?![\s\S]*(?:(?<!\bnpm\s)(?<![\w-])CI(?![\w-])|\bCodeQL\b|[\w-]\.ya?ml\b))/i;

const RELEASE: readonly AllOf[] = [
  [/\bpublish\b/i],
  [/\b(?:npm|pnpm|yarn|bun|npx|make|just|cargo|changeset|release-it)\b/i, /\brelease\b/i],
  [/\b(?:semantic-release|goreleaser)\b/i],
  [/\bgh\s+release\b/i],
  [/\brelease\.(?:sh|mjs)\b/i],
  [/\bnpm-release\b/i],
  [/\bgit\s+tag\b/i],
  [/\bpush\b/i, /--tags\b|--follow-tags\b|\brefs\/tags\/|\bv\d/i],
  [/\btwine\s+upload\b/i],
  [/\bgem\s+push\b/i],
  [/\bdocker\s+push\b/i],
  [/\bworkflow\s+run\b/i, RELEASE_WORKFLOW],
  // The same start through the API.
  [/\/dispatches\b/i, RELEASE_WORKFLOW],
  // Started by its number or a variable, a workflow could be the one that releases.
  [
    /\bworkflow\s+run\s+(?=\S)(?!["']?(?:CI|CodeQL|[^\s-]\S*\.ya?ml)["']?(?=\s|$))/i,
    /(?:^|\s)(?:\d+|\$\S+)(?=\s|$)/,
  ],
  [/\/workflows\/(?![^\s/]*\.ya?ml\b)[^\s/]+\/dispatches\b/i],
  // A run started again: the release's, or one the card doesn't name as another workflow's.
  [/\bgh\b/i, /\brerun\b/i, RELEASE_WORKFLOW],
  [/\bgh\b/i, /\brerun\b/i, NO_OTHER_WORKFLOW],
  [/\/(?:runs|jobs)\/[^\s/]+\/rerun/i, RELEASE_WORKFLOW],
  [/\/(?:runs|jobs)\/[^\s/]+\/rerun/i, NO_OTHER_WORKFLOW],
];
const DEPLOY: readonly AllOf[] = [
  [/\bdeploy(?:ment)?s?\b/i],
  [/\bvercel\b/i, /--prod\b/i],
  [/\bfly(?:ctl)?\b/i, /\blaunch\b/i],
  [/\bpromote\b/i],
  [/\bterraform\s+(?:apply|destroy)\b/i],
  [/\bkubectl\s+(?:apply|delete|rollout|set)\b/i],
  [/\bhelm\s+(?:install|upgrade|uninstall)\b/i],
];
const MERGE: readonly AllOf[] = [
  // Options may stand between the words (`gh pr -R owner/repo merge`), and a variable for a number.
  [/\bgh\b/i, /\bpr\b/i, /\bmerge\b/i],
  [/\/pulls\//i, /\/merge\b/i],
  [/\bmergePullRequest\b/i],
  [/\/merges\b/i],
  [/\bauto-?merge\b/i],
  // A push to a branch others build on lands the change, as a merge does.
  [
    /\bgit\b/i,
    /\bpush\b/i,
    /(?:[\s:+/]|^)(?:main|master|harden|trunk|develop|production)(?![\w./-])/i,
  ],
];

/**
 * A longer card is read by a person. The message about an allowed card shows all of it, so this
 * is also the most it shows.
 */
export const CARD_SHOWN_MAX = 20_000;

const GH = String.raw`\bgh\s+(?:(?:-R|--repo)[\s=]+\S+\s+)?`;
/** Steps that are the owner's own, whatever they said: a card for one is never answered here. */
const OWNERS_ALONE: readonly (readonly [AllOf, string])[] = [
  [[/(?:^|[^\w-])--admin\b/i], "It overrides the repository's protection."],
  [
    [/pending_deployments|\/deployment_protection|\/runs\/\d+\/(?:approve|approvals)\b/i],
    "It approves a protected environment, which is the owner's review.",
  ],
  [
    [/\bsync-merge\.sh\b|\bsync-approved\b/i],
    "An upstream sync is approved and merged on the owner's own yes for that head.",
  ],
  [
    [/\bsync-waiver|\bWaive sync quarantine\b/i],
    "The sync quarantine is waived by the owner only.",
  ],
  [
    [
      new RegExp(
        String.raw`\/branches\/[^\s/]+\/protection|\brulesets?\b|\/environments\/|${GH}(?:secret|auth|variable|ruleset)\b|\/(?:actions|dependabot|codespaces)\/(?:organization-)?(?:secrets|variables)\b`,
        "i",
      ),
    ],
    "It changes who may merge or release, a stored secret or a repository variable.",
  ],
  [
    [/\brepos\//i, /\/(?:collaborators|invitations|keys)\b/i],
    "It changes who can reach the repository.",
  ],
  [
    [new RegExp(String.raw`\bdeploy-key\b|${GH}(?:ssh-key|gpg-key)\b`, "i")],
    "It changes who can reach the repository.",
  ],
  [
    [
      new RegExp(
        String.raw`--visibility\b|\bvisibility=|\bprivate=|${GH}repo\s+(?:delete|archive|rename|transfer)\b`,
        "i",
      ),
    ],
    "It changes who can see the repository, or removes it.",
  ],
];

/** The card, and once more without quotes and backslashes, which a shell takes out too. */
const readings = (text: string) => `${text}\n${text.replace(/["'\\]/g, "")}`;

const textOf = (card: Approval) =>
  [
    card.title,
    card.reason,
    card.command,
    card.toolName,
    ...(card.paths ?? []),
    card.toolInput === undefined ? undefined : JSON.stringify(card.toolInput),
  ]
    .filter((t): t is string => typeof t === "string")
    .join("\n");

/** The one place that says why a card stays with the owner; null when a manager may allow it. */
export function cardIsTheOwners(card: Approval): string | null {
  if (card.action === "secrets") return "It reaches a secret or a sign-in.";
  if (card.url) return "It asks a person to open a link, such as a sign-in.";
  const text = textOf(card);
  if (text.length > CARD_SHOWN_MAX) return "It is too long to judge and to show them whole.";
  if (CREDENTIAL_WORDS.test(`${card.title}\n${card.reason ?? ""}`)) {
    return "It is about a credential or a sign-in.";
  }
  const words = `${card.command ?? ""} ${(card.paths ?? []).join(" ")}`.split(/[\s"'`=;|&<>()]+/);
  if (words.some((w) => w && isSecretPath(w))) return "It names a file that holds secrets.";
  return OWNERS_ALONE.find(([all]) => some([all], readings(text)))?.[1] ?? null;
}

/** What allowing a card needs: approvals, and the release, deploy or merge it carries out. */
export function cardCovers(card: Approval): OwnerGrantCover[] {
  const text = readings(textOf(card));
  return [
    "approvals",
    ...(some(RELEASE, text) ? (["release"] as const) : []),
    ...(some(DEPLOY, text) ? (["deploy"] as const) : []),
    ...(some(MERGE, text) ? (["merge"] as const) : []),
  ];
}

export function questionIsTheOwners(question: Question): string | null {
  if (question.mcpServer) {
    return `It is a form of the ${question.mcpServer} MCP server: the answers go to that server as data.`;
  }
  const asked = question.questions.map((q) => `${q.header ?? ""}\n${q.question}`).join("\n");
  return CREDENTIAL_WORDS.test(asked) ? "It asks about a credential or a sign-in." : null;
}

/** A question that shows lines to agree to (the vision) is a decision on a protected file. */
export function questionCovers(question: Question): OwnerGrantCover[] {
  return question.questions.some((q) => q.hardenDiff !== undefined)
    ? ["approvals", "protected_areas"]
    : ["approvals"];
}
