import { SettingsSection } from "@/components/settings/settings-ui";

/**
 * What a sandbox doesn't protect against, where a person setting sandboxes up looks
 * (`docs/codeharden-cloud-sandboxes.md` §9.4, "What stays open"; `docs/sandboxes.md`, the same
 * list): said plainly, so no one takes the restricted network, the brokered token or a public
 * link for more than they are.
 */
export const SANDBOX_LIMITS: { title: string; text: string }[] = [
  {
    title: "Data can still leave through the hosts a restricted network allows.",
    text: "It stops connections to other hosts, not what is sent to the allowed ones: GitHub takes a push or a gist with any token an agent is handed, the package registries take a publish, and a provider's API takes any key. The network is matched by the name in the connection's handshake, so a site behind the same front as an allowed host may be reachable.",
  },
  {
    title: "While a push runs, the GitHub token works for any ref of the repository.",
    text: "On Vercel the sandbox holds only a placeholder, which the provider's proxy swaps for the token on git's requests to this repository from just before the push starts until it ends. The sandbox reports the push's size, so an agent can always get the longest window: 5 minutes, plus about a minute while the rule is taken off. The proxy can't see which ref a request updates, so an agent that reads the placeholder from the push can update any branch, tag or other ref GitHub doesn't protect, and it can start a push itself by opening a pull request. The app reads every ref GitHub lists before, right after and 5 minutes after every push, and holds the session when its own pushes don't explain a change. That is detection after the fact: it misses a change undone between two readings, an update that lands after the last one and refs GitHub doesn't list. Rulesets on every branch and tag (at least the default branch) are what stop it. On Docker the token itself is in the push's git process while it runs.",
  },
  {
    title: "Every sandbox push depends on GitHub's API.",
    text: "The refs are read three times per push with your GitHub sign-in: a GitHub outage or rate limit refuses sandbox pushes, and a repository with very many refs makes every push slower.",
  },
  {
    title:
      "A security hold stops what goes through the app, until a person on this computer lifts it.",
    text: "The held session's turn is interrupted and its sandbox stopped by the app (disk kept), and no turn, answer, push, pull request, handoff, dev preview, public link or other tool of the session goes through from any device, nor does anything wake its sandbox. If that stop fails, a process the agent left in the sandbox keeps running until a later stop succeeds. An unreadable holds file, or record of owed ref checks, holds every session in a cloud sandbox until it is repaired here; repairing first reads the file again and keeps it when it now reads (with the holds raised since), and only a file that still can't be read is set aside, ending what it held while keeping the holds raised since.",
  },
  {
    title: "A key at the proxy can't be read, but it can be used.",
    text: "Any request from the sandbox to that provider's API gets the key while the sandbox exists. The key is stored in the sandbox's network policy at Vercel until the sandbox is deleted or delivery goes back over the link: anyone with your team's access is trusted with it, and a sandbox whose session is gone keeps its stored rule until it is deleted.",
  },
  {
    title: "Where the proxy sends a request isn't verified.",
    text: "Whether Vercel's proxy checks the provider's certificate and the name the sandbox asked for, or forwards to an address the sandbox chose, hasn't been checked. If it forwards without checking, a key or token it adds could reach someone else. The live checklist in the sandboxes guide tests it.",
  },
  {
    title: "A removed rule is checked from inside the sandbox.",
    text: "An agent with root there could fake that answer. What really ends a rule is the write itself and a stop; a rule laid for a git operation never outlives the sandbox's run, every new link writes the whole policy again, and a sandbox whose rule can't be confirmed removed is stopped (and stopped again every minute until its provider confirms it).",
  },
  {
    title: "Anyone with access to your Vercel team or project is inside the boundary.",
    text: "They can run commands in these sandboxes, see what runs there (the code, a key sent over the link, a token during a git operation) and spend your team's credit. Use a project of its own for CodeHarden's sandboxes and a team-scoped token with an expiry.",
  },
  {
    title: "A public link is an inbound door into the sandbox.",
    text: "The agent runs as the same user as the gate and can serve anything on its port. Whoever opens the link first gets in (a chat app's link preview counts), and sees what the dev server shows a browser on the sandbox itself. The link's close is confirmed by the provider's routes, not by trying the address. Behind the provider's edge all visitors may share one address, so the gate's connection cap (256) is effectively one total.",
  },
  {
    title: "A public link can keep a paid sandbox running for its whole lifetime.",
    text: "Only requests from outside the sandbox count as use, but the sandbox's runner reports that: an agent with root there can make it report anything, or serve a page that polls from a visitor's open tab. Either way a link keeps a sandbox running at most for its lifetime (60 minutes by default, up to 24 hours if raised on this computer), never past the spending cap.",
  },
  {
    title: "Continue on … moves an agent's work across places.",
    text: "Moving from a sandbox to this computer brings code and text an isolated agent wrote: the brief reaches the new agent as quoted text from the previous session, but its branch is checked out here and the project's setup runs on it. Any signed-in device can start a handoff: a wip: commit of the files it confirms, a push of the session's branch and a paid sandbox start, within the caps.",
  },
  {
    title: "The handoff's file list protects against accidents, not a hostile agent.",
    text: "In a sandbox the list and the wip: commit are made by the sandbox's runner, which the agent controls; commits already on the branch aren't listed; the credential check works by file name only.",
  },
  {
    title: "The runner image is only partly locked.",
    text: "The agent CLIs come from a lockfile shipped with the app (exact versions, each checked against its sha512 hash by npm ci). The rest is taken as it is when the image is prepared: the base image vercel/sandbox/node:24, by its name; Google Chrome stable; the OS packages; the runner bundle's own dependencies, installed without a lockfile (node-pty and playwright-core at exact versions, @napi-rs/keyring in a range, and everything they pull in floating); and whatever the agent CLIs' install scripts download, which run as root and aren't checked.",
  },
  {
    title: "A turn that never ends at the spending cap",
    text: "keeps its sandbox running until its current run expires (at most about an hour more).",
  },
  {
    title: "A key sent over the link is readable by the agent",
    text: "in its own sandbox, as on this computer; a key at the provider's proxy isn't (see above).",
  },
];

export function SandboxLimitsSection() {
  const item = "px-4 py-2.5 text-xs leading-relaxed";
  return (
    <div data-testid="sandbox-limits">
      <SettingsSection
        title="What sandboxes don't protect against"
        description="A sandbox keeps an agent's work off this computer and narrows where it can connect. These are the limits to keep in mind."
      >
        {SANDBOX_LIMITS.map((limit) => (
          <p key={limit.title} className={item}>
            <strong>{limit.title}</strong> {limit.text}
          </p>
        ))}
      </SettingsSection>
    </div>
  );
}
