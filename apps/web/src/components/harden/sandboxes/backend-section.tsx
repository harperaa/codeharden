import type {
  CloudBackendSettings,
  HardenSandboxBackendInfo,
  HardenSandboxBackendStatus,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { SettingRow } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { OptionalRows } from "./backend-optional";
import { CardPanel, RequiredItem, SignInPointerRow, useAgentSignedIn } from "./backend-panels";
import { CredentialRow } from "./credential-row";
import { RunnerImageRow } from "./prepare-row";
import { scopeNotice } from "./scope-notice";
import { SetupGuideRow } from "./setup-guide";
import { SandboxStateBadge } from "./state-badge";
import { checkedAgo, sandboxStatusKey, useLiveSandboxes } from "./use-sandboxes";

/**
 * One cloud backend on the Sandboxes page (design §7), in two sub-panels. "Required to use …" is
 * a checklist in the order it is done, each item marked done or not: its setup guide, the
 * credentials it can't run without, the switch, the connection test, an agent's sign-in for
 * sandboxes (a pointer to its section below) and, last, the runner image when the backend makes
 * one. "Optional settings" holds everything with a working default (`OptionalRows`). What it
 * offers comes from its capabilities; nothing here knows which provider it is.
 */
export function BackendSection({
  info,
  status,
  remote,
  onChange,
}: {
  info: HardenSandboxBackendInfo;
  status: HardenSandboxBackendStatus | undefined;
  remote: boolean;
  onChange: (patch: Partial<CloudBackendSettings>) => void;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const { settings, capabilities } = info;
  const test = useMutation({
    mutationFn: () => client.hardenSandboxes.test(info.backend),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: sandboxStatusKey });
      if (result.state === "available") toast.success(`${info.label}: connected`);
      else toast.error(`${info.label}: ${result.status.reason ?? "the test failed"}`);
    },
    onError: (e) => toast.error("The test didn't run", { description: e.message }),
  });
  const canTest = status && status.state !== "off" && status.state !== "not_set_up";
  const required = info.credentials.filter((c) => c.required);
  const configured = required.every((c) => c.set);
  // What was made where a `scope` credential says: it stays there if that credential changes.
  const live = useLiveSandboxes();
  const madeHere = {
    sandboxes: live.data?.sandboxes.filter((s) => s.backend === info.backend).length ?? 0,
    images: info.snapshots.length,
  };
  const signedIn = useAgentSignedIn();
  const done = {
    on: settings.enabled,
    connected: status?.state === "available",
    signedIn: signedIn === true,
    image: info.snapshots.length > 0,
  };
  const ready =
    configured &&
    done.on &&
    done.connected &&
    done.signedIn &&
    (!capabilities.snapshots || done.image);
  return (
    <section className="mb-10" data-testid={`sandbox-backend-${info.backend}`}>
      <h2 className="text-[15px] font-semibold tracking-tight">{info.label}</h2>
      {info.description && (
        <p className="mt-1 text-[13px] text-muted-foreground">{info.description}</p>
      )}
      <CardPanel
        title={`Required to use ${info.label}`}
        testId="sandbox-required"
        description={
          ready ? (
            <span className="text-status-done" data-testid="sandbox-required-ready">
              {`Ready: new sessions can run on ${info.label}.`}
            </span>
          ) : (
            "Do these in order; each shows whether it is done."
          )
        }
      >
        {info.setupGuide && <SetupGuideRow guide={info.setupGuide} configured={configured} />}
        {required.map((credential) => (
          <RequiredItem key={credential.key} id={credential.key} done={credential.set}>
            <CredentialRow
              backendLabel={info.label}
              field={credential}
              remote={remote}
              notice={
                credential.scope && credential.set ? scopeNotice(credential.label, madeHere) : null
              }
            />
          </RequiredItem>
        ))}
        <RequiredItem id="on" done={done.on}>
          <SettingRow
            label="On"
            help={
              remote && !settings.enabled
                ? "A backend is turned on on the computer running the app."
                : "Offered for new sessions. Turning it off keeps its sandboxes; they're listed below."
            }
          >
            <Switch
              aria-label={`${info.label} on`}
              checked={settings.enabled}
              disabled={remote && !settings.enabled}
              onCheckedChange={(enabled) => onChange({ enabled })}
              data-testid="sandbox-enabled"
            />
          </SettingRow>
        </RequiredItem>
        <RequiredItem id="connection" done={done.connected}>
          <SettingRow
            label="Status"
            help={
              status && status.state !== "available" ? (
                <span data-testid="sandbox-reason">
                  {[status.status.reason, status.status.fix].filter(Boolean).join(". ")}
                </span>
              ) : status?.testedAt ? (
                <span data-testid="sandbox-checked">
                  {status.status.detail ? `${status.status.detail}. ` : ""}
                  {`Checked ${checkedAgo(status.testedAt)}. Testing makes no sandbox and bills nothing.`}
                </span>
              ) : undefined
            }
          >
            <div className="flex items-center gap-3">
              {status ? (
                <SandboxStateBadge state={status.state} detail={status.status.version} />
              ) : (
                <span className="text-xs text-muted-foreground">Checking…</span>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={!canTest || test.isPending}
                onClick={() => test.mutate()}
                data-testid="sandbox-test"
              >
                {test.isPending ? "Testing…" : "Test connection"}
              </Button>
            </div>
          </SettingRow>
        </RequiredItem>
        <RequiredItem id="sign-in" done={done.signedIn}>
          <SignInPointerRow signedIn={signedIn} />
        </RequiredItem>
        {capabilities.snapshots && (
          <RequiredItem id="runner-image" done={done.image}>
            <RunnerImageRow info={info} status={status} />
          </RequiredItem>
        )}
      </CardPanel>
      <CardPanel
        title="Optional settings"
        testId="sandbox-optional"
        description="Each has a working default, stated in its help; change only what you need."
      >
        <OptionalRows info={info} status={status} remote={remote} onChange={onChange} />
      </CardPanel>
    </section>
  );
}
