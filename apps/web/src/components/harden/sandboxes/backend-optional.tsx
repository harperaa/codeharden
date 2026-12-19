import {
  type CloudBackendSettings,
  defaultCloudBackendSettings,
  type HardenSandboxBackendInfo,
  type HardenSandboxBackendStatus,
} from "@codeden/contracts";
import { NumberField } from "@/components/common/number-field";
import { SettingRow } from "@/components/settings/settings-ui";
import { CredentialRow } from "./credential-row";
import { NetworkRows } from "./network-field";
import { PlanRow } from "./plan-row";
import { PublicLinksRow } from "./public-links-row";
import { SpendRows } from "./spend-rows";

const field = { wrapperClassName: "w-24", className: "h-8 text-xs" };
const select =
  "h-8 rounded-md border border-border bg-background px-2 text-xs disabled:cursor-not-allowed disabled:opacity-50";

/** What every setting is before anyone changes it, stated in its help. */
const DEFAULTS = defaultCloudBackendSettings(false);

/**
 * A cloud backend's optional settings: everything with a working default, each saying its
 * default. Credentials the backend can do without come first; then where and how big its
 * sandboxes are, how long they may run, how many at once, when they stop, the spending, the
 * outbound network and public preview links. The rows and what they save are unchanged.
 */
export function OptionalRows({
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
  const { settings, capabilities } = info;
  const runCapMax = capabilities.maxRunMs
    ? Math.floor(capabilities.maxRunMs / 60_000)
    : 7 * 24 * 60;
  // Raising a limit that bounds spending is the computer running the app's (the server refuses).
  const onlyLower = remote ? " From another device it can only be lowered." : "";
  return (
    <>
      {info.credentials
        .filter((c) => !c.required)
        .map((credential) => (
          <CredentialRow
            key={credential.key}
            backendLabel={info.label}
            field={credential}
            remote={remote}
          />
        ))}
      <PlanRow plan={status?.plan} settings={settings} remote={remote} onChange={onChange} />
      {capabilities.regions.length > 1 && (
        <SettingRow label="Region" help="Where new sandboxes run. Default: the provider's default.">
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
      <SettingRow
        label="Size"
        help="CPU and memory of each new sandbox. Default: the smallest that fits."
      >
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
          help={`A run longer than this is stopped and resumed between turns. Empty (the default): the provider's ${runCapMax} minutes.${onlyLower}`}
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
        help={`More sandboxes than this wait for one to stop. Default: ${DEFAULTS.concurrency}.${onlyLower}`}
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
        help={`No turn, typing in a terminal or viewer for this long stops a sandbox to save cost; its disk is kept and the next message wakes it. Default: ${DEFAULTS.idleStopMinutes}.${onlyLower}`}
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
        help={`A question or approval left unanswered, or a terminal nobody types in, keeps a sandbox running this long at most (never less than the idle stop); a running turn is never stopped. Its disk is kept and the session keeps its place: answering wakes it. An answer to a question goes to the agent with the resume; an approval is asked again. Default: ${DEFAULTS.waitingStopMinutes}.${onlyLower}`}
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
    </>
  );
}
