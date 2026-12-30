/**
 * What the owner can do in the web app that no manager does for them, and why. With `controls.ts`
 * it covers every route that changes something (`test/harden-owner-controls.test.ts` fails on a
 * new route that is in neither). `route` is `METHOD /path`; a `*` at the end stands for the rest.
 */
export interface Excluded {
  what: string;
  why: string;
  routes: readonly string[];
}

export const EXCLUDED: readonly Excluded[] = [
  {
    what: "API keys, tokens and other credentials",
    why: "Nobody enters or reads a credential through an agent.",
    routes: [
      "PUT /secrets/:key",
      "DELETE /secrets/:key",
      "PUT /harden/sandboxes/settings/credentials/:key",
      "DELETE /harden/sandboxes/settings/credentials/:key",
    ],
  },
  {
    what: "Sign-ins (agent CLIs, GitHub, sandboxes)",
    why: "A person signs in themselves.",
    routes: [
      "POST /setup/login/:tool",
      "POST /execution/account",
      "* /harden/sandboxes/sign-in*",
      "POST /auth/sign-in",
      "POST /auth/sign-out",
    ],
  },
  {
    what: "Network access, its password, trusted origins and devices",
    why: "Who can reach the app is decided by a person at the computer.",
    routes: ["* /network*"],
  },
  {
    what: "Agent config files, skills, MCP servers and hooks",
    why: "They run code in every later session and may hold credentials.",
    routes: ["* /agent-config*"],
  },
  {
    what: "Setting up or starting a dev preview or a prod preview",
    why: "A preview runs commands a person confirmed; only a person starts one. Stopping is allowed.",
    routes: [
      "PUT /dev-preview/limits",
      "PUT /dev-preview/projects/:id",
      "DELETE /dev-preview/projects/:id",
      "POST /dev-preview/projects/:id/base/update",
      "POST /dev-preview/sessions/:id/start",
      "POST /dev-preview/sessions/:id/open",
      "PUT /harden/prod-preview/settings",
      "PUT /harden/prod-preview/instance/projects/:id",
      "POST /harden/prod-preview/projects/:id/confirm-repository",
      "POST /harden/prod-preview/sessions/:id/start",
      "POST /harden/prod-preview/sessions/:id/link",
      "POST /projects/:id/factory/preview",
    ],
  },
  {
    what: "Making a public preview link",
    why: "It puts work in front of anyone; a person decides that. Revoking one is allowed.",
    routes: ["POST /harden/sandboxes/sessions/:id/public-link"],
  },
  {
    what: "Security holds, stop repairs and the sandbox spending record",
    why: "They stand after something went wrong, for a person to look at.",
    routes: [
      "* /harden/sandboxes/security-holds*",
      "POST /harden/sandboxes/must-stop/repair",
      "* /harden/sandboxes/ledger*",
    ],
  },
  {
    what: "Setting up and testing a sandbox backend",
    why: "It goes with its credentials, which a person enters.",
    routes: ["POST /harden/sandboxes/test", "POST /harden/sandboxes/prepare"],
  },
  {
    what: "Verification's record: accepting a head, escapes, findings, lessons, proposals",
    why: "It says what a person vouched for, so only a person writes it.",
    routes: [
      "POST /harden/dashboard/verification/accept",
      "* /harden/dashboard/verification/escapes*",
      "* /harden/dashboard/verification/findings*",
      "* /harden/dashboard/verification/record*",
      "* /harden/dashboard/verification/shared*",
      "POST /harden/dashboard/verification/projects/:id/lessons*",
      "POST /harden/dashboard/verification/projects/:id/proposals*",
      "POST /harden/dashboard/verification/projects/:id/shared-checks*",
    ],
  },
  {
    what: "Secure Foundation",
    why: "It creates accounts' projects and repositories; a person walks through it.",
    routes: ["* /secure-foundation*"],
  },
  {
    what: "The tutorial and the first setup",
    why: "They are for the person.",
    routes: ["* /tutorial*", "POST /setup/complete", "POST /setup/claude-sdk/install"],
  },
  {
    what: "Shutting the app down",
    why: "Nothing could start it again.",
    routes: ["POST /shutdown"],
  },
  {
    what: "Importing automations",
    why: "They are somebody else's text; a person reads them first.",
    routes: [
      "POST /automations/import",
      "POST /automations/import/preview",
      "POST /automations/import/link",
    ],
  },
  {
    what: "Owner grants themselves",
    why: "The owner ends them in the app; a manager ends its own with end_owner_grant.",
    routes: ["* /harden/owner-grants*"],
  },
  {
    what: "Work with tools of its own: sessions, messages, answers, pull requests, issues, projects",
    why: "Use start_session, message_session, merge_pull_request, allow_large_pull_request, answer_approval, the GitHub tools, create_project and create_app_project.",
    routes: [
      "POST /harden/dashboard/verification/projects/:id/prs/:n/allow-size",
      "POST /den/projects",
      "POST /sessions",
      "POST /sessions/:id/messages",
      "POST /sessions/:id/steer",
      "POST /sessions/:id/respond",
      "POST /sessions/:id/fork",
      "POST /sessions/:id/handoff",
      "POST /sessions/:id/review",
      "PATCH /sessions/:id/queue/:messageId",
      "DELETE /sessions/:id/queue/:messageId",
      "POST /sessions/:id/queue/:messageId/send-now",
      "* /orchestration*",
      "POST /prs/:id/merge",
      "POST /projects/:id/github/sync",
      "* /projects/:id/github/issues*",
      "POST /projects",
      "* /harden/sandboxes/sessions/:id/handoff*",
    ],
  },
  {
    what: "Closing or undoing a pull request of a project without GitHub",
    why: "That work has no CI that a manager's decision could rest on, so a person decides on it.",
    routes: ["POST /prs/:id/close", "POST /prs/:id/undo"],
  },
  {
    what: "Files, commits and the browser of a session",
    why: "The session's agent does that work itself.",
    routes: [
      "POST /sessions/:id/diff",
      "POST /sessions/:id/restore",
      "* /sessions/:id/git*",
      "* /sessions/:id/browser*",
      "POST /fs/mkdir",
      "PUT /files",
      "POST /artifacts/uploads",
    ],
  },
  {
    what: "Helpers of the page itself",
    why: "They change nothing the owner set.",
    routes: [
      "POST /remote-image",
      "POST /tts",
      "POST /stt",
      "POST /utility/speech-summary",
      "POST /images/test",
      "POST /harden/dashboard/refresh",
      "POST /harden/dashboard/actions",
    ],
  },
];
