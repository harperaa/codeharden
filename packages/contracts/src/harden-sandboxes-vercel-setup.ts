import { HARDEN_COMMAND, HARDEN_PRODUCT_NAME } from "./harden-channel";
import type { CloudCredentialField } from "./harden-sandboxes-settings";
import type { CloudSetupGuide } from "./harden-sandboxes-setup";

/**
 * What Settings › Sandboxes says about setting up Vercel Sandbox: each credential's help line and
 * the setup guide, written once for the server's driver and the mock client. Every place and
 * command is from Vercel's own documentation and the Vercel CLI's help, read on 2026-12-01:
 * - "Managing projects" (vercel.com/docs/projects/managing-projects): the dashboard makes a project
 *   from a Git repository or a template ("You can either import from an existing Git repository or
 *   use one of our templates"), so an empty one is made with the CLI;
 * - "vercel project" (vercel.com/docs/cli/project): "Create a new project. The `name` argument is
 *   required"; names are lowercase letters, digits, `.`, `_` and `-`; "Global Options"
 *   (vercel.com/docs/cli/global-options): `--scope` "runs a Vercel CLI command against a specific
 *   team … Pass the team's slug or ID";
 * - "General settings" (vercel.com/docs/project-configuration/general-settings): "Open Settings in
 *   the sidebar. Under General, scroll down until you find Project ID. The ID should start prj_";
 * - "Account Management" (vercel.com/docs/accounts#find-your-team-id): the team's Settings ›
 *   General › Team ID;
 * - "Access tokens" (vercel.com/docs/accounts/access-tokens): made at vercel.com/account/tokens,
 *   Scope "select a team … select All Projects for team access", then "Choose an expiration";
 * - "Sandbox Authentication" (vercel.com/docs/sandbox/concepts/authentication): an access token
 *   needs the team ID, the project ID and "A Vercel access token with access to the team", and "A
 *   sandbox you create then belongs to the token's project";
 * - "Vercel Sandbox pricing and quotas" (vercel.com/docs/sandbox/pricing): every plan has it;
 *   Hobby within its included usage, Pro "charged against your $20/month credit".
 * Not confirmed, so not said: whether Vercel Sandbox accepts a token scoped to one project.
 */

const PROJECT = `${HARDEN_COMMAND}-sandboxes`;

const DOCS = {
  cliProject: { label: "vercel project", url: "https://vercel.com/docs/cli/project" },
  scope: { label: "--scope", url: "https://vercel.com/docs/cli/global-options" },
  projectId: {
    label: "Project ID",
    url: "https://vercel.com/docs/project-configuration/general-settings",
  },
  teamId: { label: "Team ID", url: "https://vercel.com/docs/accounts#find-your-team-id" },
  tokens: { label: "Access tokens", url: "https://vercel.com/docs/accounts/access-tokens" },
  auth: {
    label: "Sandbox authentication",
    url: "https://vercel.com/docs/sandbox/concepts/authentication",
  },
  pricing: { label: "Sandbox pricing", url: "https://vercel.com/docs/sandbox/pricing" },
} as const;

/** The three credentials, in the order the page lists them. */
export const VERCEL_CREDENTIAL_FIELDS: CloudCredentialField[] = [
  {
    key: "harden.vercel.token",
    label: "Access token",
    help: "How this app calls Vercel's API for you. Create one at vercel.com/account/tokens with Scope set to your team, and an expiry. Only this computer's server uses it; it never enters a sandbox.",
    required: true,
  },
  {
    key: "harden.vercel.team-id",
    label: "Team ID",
    help: "The Vercel team the sandboxes run in and are billed to: the team's Settings › General › Team ID (starts with team_).",
    required: true,
    scope: true,
  },
  {
    key: "harden.vercel.project-id",
    label: "Project ID",
    help: `The Vercel project every sandbox and runner image of this install is made in: use one made only for ${HARDEN_PRODUCT_NAME}. The project's Settings › General › Project ID (starts with prj_).`,
    required: true,
    scope: true,
  },
];

/** The steps on the Vercel Sandbox card, the same as `docs/sandboxes.md`'s. */
export const VERCEL_SETUP_GUIDE: CloudSetupGuide = {
  title: "Set up Vercel Sandbox",
  steps: [
    {
      title: `Make a Vercel project only for ${HARDEN_PRODUCT_NAME}'s sandboxes`,
      detail: `Every sandbox this install starts is created and billed there, and anyone who can use that project can make sandboxes the app treats as its own. Vercel's dashboard makes projects from a Git repository or a template, so make an empty one with Vercel's CLI (sign in first with npx vercel login; <your-team> is your team's slug or ID):`,
      command: `npx vercel project create ${PROJECT} --scope <your-team>`,
      links: [DOCS.cliProject, DOCS.scope],
    },
    {
      title: "Copy its Project ID (starts with prj_)",
      detail: "In the project: Settings › General › Project ID. Paste it into Project ID below.",
      command: null,
      links: [DOCS.projectId],
    },
    {
      title: "Copy the Team ID (starts with team_)",
      detail: "In the team: Settings › General › Team ID. Paste it into Team ID below.",
      command: null,
      links: [DOCS.teamId],
    },
    {
      title: "Create an access token for that team, with an expiry",
      detail:
        "At vercel.com/account/tokens: under Scope pick the team and All Projects, then choose an expiration. Paste it into Access token below: it goes to this computer's keychain and the page never shows it again.",
      command: null,
      links: [DOCS.tokens, DOCS.auth],
    },
    {
      title: "Turn it On, Test connection, then Prepare now and set the monthly cap",
      detail:
        "Testing makes no sandbox and bills nothing; it reads the team's plan when the token may. If Optional settings › Plan says it couldn't be read, choose your plan there, or data transfer is priced at the region's rate and runs are capped at 45 minutes. Prepare now builds the runner image in a short-lived sandbox, which bills that run (on Hobby, from the included usage). Then set Monthly spending cap below.",
      command: null,
      links: [DOCS.pricing],
    },
  ],
};
