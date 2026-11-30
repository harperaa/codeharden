import type {
  CloudBackendSettings,
  HardenSandboxBackendInfo,
  HardenSandboxBackendStatus,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { NumberField } from "@/components/common/number-field";
import { SettingRow, SettingsSection } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { CredentialRow } from "./credential-row";
import { NetworkRows } from "./network-field";
import { RunnerImageRow } from "./prepare-row";
import { PublicLinksRow } from "./public-links-row";
import { SpendRows } from "./spend-rows";
import { SandboxStateBadge } from "./state-badge";
import { checkedAgo, sandboxStatusKey } from "./use-sandboxes";

const field = { wrapperClassName: "w-24", className: "h-8 text-xs" };
const select =
  "h-8 rounded-md border border-border bg-background px-2 text-xs disabled:cursor-not-allowed disabled:opacity-50";

/**
 * One cloud backend on the Sandboxes page (design §7): its state and the last check, the
 * switch, its credentials, where and how big its sandboxes are, how long they may run, how many
 * at once, when an idle one stops, and its outbound network. What it offers comes from its
 * capabilities; nothing here knows which provider it is.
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
  const runCapMax = capabilities.maxRunMs
    ? Math.floor(capabilities.maxRunMs / 60_000)
    : 7 * 24 * 60;
  const canTest = status && status.state !== "off" && status.state !== "not_set_up";
  // Raising a limit that bounds spending is the computer running the app's (the server refuses).
  const onlyLower = remote ? " From another device it can only be lowered." : "";
  return (
    <div data-testid={`sandbox-backend-${info.backend}`}>
      <SettingsSection title={info.label} description={info.description ?? undefined}>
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
        {info.credentials.map((credential) => (
          <CredentialRow
            key={credential.key}
            backendLabel={info.label}
            field={credential}
            remote={remote}
          />
        ))}
        {capabilities.regions.length > 1 && (
          <SettingRow label="Region" help="Where new sandboxes run.">
            <select
              aria-label="Region"
              className={select}
              value={settings.region ?? ""}
              onChange={(e) => onChange({ region: e.target.value || null })}
              data-testid="sandbox-region"
            >
              <option value="">The provider's default</option>
              {capabilities.regions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label} ({r.id})
                </option>
              ))}
            </select>
          </SettingRow>
        )}
        <SettingRow label="Size" help="CPU and memory of each new sandbox.">
          <select
            aria-label="Size"
            className={select}
            value={settings.sizeId ?? ""}
            onChange={(e) => onChange({ sizeId: e.target.value || null })}
            data-testid="sandbox-size"
          >
            <option value="">Smallest that fits</option>
            {capabilities.sizes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </SettingRow>
        {capabilities.maxRunMs !== null && (
          <SettingRow
            label="Run cap (minutes)"
            help={`A run longer than this is stopped and resumed between turns. Empty: the provider's ${runCapMax} minutes.${onlyLower}`}
          >
            <NumberField
              {...field}
              optional
              min={5}
              max={runCapMax}
              aria-label="Run cap in minutes"
              value={settings.runCapMinutes}
              onChange={(runCapMinutes) => onChange({ runCapMinutes })}
            />
          </SettingRow>
        )}
        <SettingRow
          label="At once"
          help={`More sandboxes than this wait for one to stop.${onlyLower}`}
        >
          <NumberField
            {...field}
            min={1}
            max={100}
            aria-label="Sandboxes at once"
            value={settings.concurrency}
            onChange={(concurrency) => onChange({ concurrency })}
          />
        </SettingRow>
        <SettingRow
          label="Stop when idle (minutes)"
          help={`No turn, typing in a terminal or viewer for this long stops a sandbox to save cost; its disk is kept and the next message wakes it.${onlyLower}`}
        >
          <NumberField
            {...field}
            min={1}
            max={24 * 60}
            aria-label="Stop when idle after minutes"
            value={settings.idleStopMinutes}
            onChange={(idleStopMinutes) => onChange({ idleStopMinutes })}
          />
        </SettingRow>
        <SettingRow
          label="Stop when waiting on you (minutes)"
          help={`A question or approval left unanswered, or a terminal nobody types in, keeps a sandbox running this long at most (never less than the idle stop); a running turn is never stopped. Its disk is kept and the session keeps its place: answering wakes it. An answer to a question goes to the agent with the resume; an approval is asked again.${onlyLower}`}
        >
          <NumberField
            {...field}
            min={5}
            max={24 * 60}
            aria-label="Stop when waiting on you after minutes"
            value={settings.waitingStopMinutes}
            onChange={(waitingStopMinutes) => onChange({ waitingStopMinutes })}
            data-testid="sandbox-waiting-stop"
          />
        </SettingRow>
        <SpendRows
          settings={settings}
          spend={status?.spend}
          label={info.label}
          remote={remote}
          onChange={onChange}
        />
        <NetworkRows
          policy={capabilities.networkPolicy}
          network={settings.network}
          extraHosts={settings.extraHosts}
          remote={remote}
          onChange={onChange}
        />
        <PublicLinksRow
          label={info.label}
          max={capabilities.publicPorts.max}
          on={settings.publicLinks}
          minutes={settings.publicLinkMinutes}
          remote={remote}
          onChange={(publicLinks) => onChange({ publicLinks })}
          onMinutes={(publicLinkMinutes) => onChange({ publicLinkMinutes })}
        />
        {capabilities.snapshots && <RunnerImageRow info={info} status={status} />}
      </SettingsSection>
    </div>
  );
}
