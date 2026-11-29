import { SettingsSection } from "@/components/settings/settings-ui";

/**
 * What a sandbox doesn't protect against, where a person setting sandboxes up looks
 * (`docs/codeharden-cloud-sandboxes.md` §9.3 and §9.4, "What stays open"): said plainly, so no
 * one takes the restricted network or the brokered token for more than they are.
 */
export function SandboxLimitsSection() {
  const item = "px-4 py-2.5 text-xs leading-relaxed";
  return (
    <div data-testid="sandbox-limits">
      <SettingsSection
        title="What sandboxes don't protect against"
        description="A sandbox keeps an agent's work off this computer and narrows where it can connect. These are the limits to keep in mind."
      >
        <p className={item}>
          <strong>Data can still leave through the hosts a restricted network allows.</strong> It
          stops connections to other hosts, not what is sent to the allowed ones: GitHub takes a
          push or a gist with any token an agent is handed, the package registries take a publish,
          and a provider's API takes any key. The network is matched by the name in the connection's
          handshake, so a site behind the same front as an allowed host may be reachable.
        </p>
        <p className={item}>
          <strong>The GitHub token is exposed while a git operation runs.</strong> The agent runs as
          the same user as the sandbox's runner. On Docker the token is in the push's git process;
          on Vercel the sandbox holds only a placeholder, which works for that repository until the
          operation's rule comes off a few seconds later. Protect your default branch: it is the
          real boundary.
        </p>
        <p className={item}>
          <strong>Anyone with access to your Vercel team or project is inside the boundary.</strong>{" "}
          They can run commands in these sandboxes, see what runs there and spend your team's
          credit. Use a project of its own for CodeHarden's sandboxes and a team-scoped token with
          an expiry.
        </p>
        <p className={item}>
          <strong>A turn that never ends at the spending cap</strong> keeps its sandbox running
          until its current run expires (at most about an hour more).
        </p>
        <p className={item}>
          <strong>A key sent over the link is readable by the agent</strong> in its own sandbox, as
          on this computer; a key at the provider's proxy isn't.
        </p>
      </SettingsSection>
    </div>
  );
}
