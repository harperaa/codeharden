import {
  type CloudCapabilities,
  HARDEN_RESTRICTED_NETWORK_NOTICE,
  HARDEN_SANDBOX_EXTRA_HOSTS_MAX,
  SandboxExtraHosts,
  type SandboxNetworkMode,
} from "@codeden/contracts";
import { useState } from "react";
import { Segmented, SettingRow } from "@/components/settings/settings-ui";
import { Textarea } from "@/components/ui/textarea";

const ON_THIS_COMPUTER = "Opening a sandbox's network is done on the computer running the app";

/** Outbound network rows for a backend: "Not available" when it can't control it. */
export function NetworkRows({
  policy,
  network,
  extraHosts,
  remote,
  onChange,
}: {
  policy: CloudCapabilities["networkPolicy"];
  network: SandboxNetworkMode;
  extraHosts: string[];
  remote: boolean;
  onChange: (patch: { network?: SandboxNetworkMode; extraHosts?: string[] }) => void;
}) {
  if (policy === "none") {
    return (
      <SettingRow label="Network" help="Outbound network from its sandboxes isn't limited.">
        <span className="text-xs text-muted-foreground" data-testid="sandbox-network-unavailable">
          Not available
        </span>
      </SettingRow>
    );
  }
  return (
    <>
      <SettingRow
        label="Network"
        help={
          network === "restricted"
            ? "Connections to GitHub, the package registries, the agents' API hosts and the hosts below only. Data can still be sent through those hosts (see What sandboxes don't protect against, below). Default: Restricted."
            : "The whole internet. A run steered by what it reads could send code anywhere. Default: Restricted."
        }
      >
        <div data-testid="sandbox-network">
          <Segmented
            value={network}
            options={[
              { value: "restricted", label: "Restricted" },
              {
                value: "open",
                label: "Open internet",
                disabled: remote && network !== "open",
                title: remote && network !== "open" ? ON_THIS_COMPUTER : undefined,
              },
            ]}
            onChange={(value) => onChange({ network: value })}
          />
        </div>
      </SettingRow>
      {network === "restricted" && (
        <ExtraHosts
          hosts={extraHosts}
          remote={remote}
          onChange={(hosts) => onChange({ extraHosts: hosts })}
        />
      )}
      {network === "restricted" && (
        <SettingRow
          label="What agents are told"
          help="One line in each session's instructions, so an agent asks for a host instead of retrying."
        >
          <p
            className="max-w-md text-xs italic text-muted-foreground"
            data-testid="sandbox-network-notice"
          >
            “{HARDEN_RESTRICTED_NETWORK_NOTICE}”
          </p>
        </SettingRow>
      )}
    </>
  );
}

/** One host per line; saved when the field is left, if every line is a plain hostname. */
function ExtraHosts({
  hosts,
  remote,
  onChange,
}: {
  hosts: string[];
  remote: boolean;
  onChange: (hosts: string[]) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const settle = () => {
    if (draft === null) return;
    const lines = draft
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter(Boolean);
    const parsed = SandboxExtraHosts.safeParse(lines);
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? "Not valid");
      return;
    }
    setProblem(null);
    setDraft(null);
    if (parsed.data.join("\n") !== hosts.join("\n")) onChange(parsed.data);
  };
  return (
    <SettingRow
      stacked
      label="Extra hosts"
      help={`Plain hostnames, one per line, matched exactly; at most ${HARDEN_SANDBOX_EXTRA_HOSTS_MAX}. Default: none.${remote ? " Hosts are added on the computer running the app; here they can only be removed." : ""}`}
    >
      <Textarea
        aria-label="Extra hosts"
        rows={3}
        className="font-mono text-xs"
        placeholder="registry.example.com"
        value={draft ?? hosts.join("\n")}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={settle}
        data-testid="sandbox-extra-hosts"
      />
      {problem && (
        <p
          className="mt-1 text-2xs text-status-failed"
          role="alert"
          data-testid="sandbox-extra-hosts-problem"
        >
          {problem}. Not saved yet.
        </p>
      )}
    </SettingRow>
  );
}
