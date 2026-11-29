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
    title: "While a push runs, the GitHub token works for any branch or tag of the repository.",
    text: "On Vercel the sandbox holds only a placeholder, which the provider's proxy swaps for the token on git's requests to this repository from just before the push starts until it ends (at most a few minutes for a large push). The proxy can't see which branch or tag a request updates, so an agent that reads the placeholder from the push can update any branch or tag GitHub doesn't protect, and it can start a push itself by opening a pull request. The app reads the repository's branches and tags before and after every push and holds the session with a security notice when anything but the session's own branch changed. Rulesets on every branch and tag (at least the default branch) are what stop it. On Docker the token itself is in the push's git process while it runs.",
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
    text: "The agent runs as the same user as the gate and can serve anything on its port. Whoever opens the link first gets in (a chat app's link preview counts), and sees what the dev server shows a browser on the sandbox itself. The link's close is confirmed by the provider's routes, not by trying the address.",
  },
  {
    title: "Continue on … moves an agent's work across places.",
    text: "Moving from a sandbox to this computer brings code and text an isolated agent wrote: the brief reaches the new agent as quoted text from the previous session, but its branch is checked out here and the project's setup runs on it. Any signed-in device can start a handoff: a wip: commit of the files it confirms, a push of the session's branch and a paid sandbox start, within the caps.",
  },
  {
    title: "The runner image installs some tools at their latest version.",
    text: "Its own packages are pinned, but the OS packages, Chromium's system libraries and what the agent CLIs' installers fetch follow their sources when the image is prepared (the design lists which, and why).",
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
