import { HARDEN_DEFAULT_PUBLIC_LINK_MINUTES } from "@codeden/contracts";
import { NumberField } from "@/components/common/number-field";
import { SettingRow } from "@/components/settings/settings-ui";
import { Switch } from "@/components/ui/switch";

/**
 * "Allow public preview links" (phase C9): off by default, turned on only on the computer
 * running the app, off from anywhere; switching it off closes every open link at once. A backend
 * that can't open a public port says "Not available" instead of offering a switch that does
 * nothing. With it on, how long a link lives (the final review's I-D): shorter from anywhere,
 * longer only on the computer running the app.
 */
export function PublicLinksRow({
  label,
  max,
  on,
  minutes,
  remote,
  onChange,
  onMinutes,
}: {
  label: string;
  /** How many public ports the backend can open (its capability); 0: none. */
  max: number;
  on: boolean;
  /** A link's lifetime in minutes (`publicLinkMinutes`). */
  minutes: number;
  remote: boolean;
  onChange: (on: boolean) => void;
  onMinutes: (minutes: number) => void;
}) {
  if (max < 1) {
    return (
      <SettingRow
        label="Public preview links"
        help={`${label} can't open a public port, so its previews are seen in the session's browser panel only.`}
      >
        <span className="text-muted-foreground text-xs" data-testid="sandbox-public-links-na">
          Not available
        </span>
      </SettingRow>
    );
  }
  return (
    <>
      <SettingRow
        label="Allow public preview links"
        help={
          remote && !on
            ? "Public preview links are allowed on the computer running the app."
            : "A person may give a running dev preview a public link behind a one-time token (never for factory or automation sessions). Anyone with the link can see that preview until it ends; the provider adds no access control of its own. A link ends when its time is up, when it is revoked, when its preview or sandbox stops, and when this is switched off. The link alone never keeps a sandbox running: only requests through it do, and a preview nobody uses lets the sandbox stop when idle. Default: off."
        }
      >
        <Switch
          aria-label={`Allow public preview links on ${label}`}
          checked={on}
          disabled={remote && !on}
          onCheckedChange={onChange}
          data-testid="sandbox-public-links"
        />
      </SettingRow>
      {on && (
        <SettingRow
          label="Public link lifetime (minutes)"
          help={`A public link is revoked this long after it was made, whatever else happens. A shorter time applies to open links at once. Default: ${HARDEN_DEFAULT_PUBLIC_LINK_MINUTES}.${remote ? " From another device it can only be shortened." : ""}`}
        >
          <NumberField
            wrapperClassName="w-24"
            className="h-8 text-xs"
            min={5}
            max={24 * 60}
            aria-label="Public link lifetime in minutes"
            value={minutes}
            onChange={onMinutes}
            data-testid="sandbox-public-link-minutes"
          />
        </SettingRow>
      )}
    </>
  );
}
