import { SettingRow, SettingsSection, useSettings } from "@/components/settings/settings-ui";
import { Switch } from "@/components/ui/switch";

/**
 * Settings › General: the factory's app preview and whether it moves your own checkout
 * (`settings.harden.factoryAppPreview`, `factoryCheckoutFollows`). Both start off in CodeHarden.
 * Only the computer running CodeHarden can change them.
 */
export function FactoryAppPreviewSettingsSection() {
  const { settings, update } = useSettings();
  const { factoryAppPreview, factoryCheckoutFollows } = settings.harden;
  return (
    <SettingsSection
      title="Factory app preview"
      description="Runs a factory project's merged default branch on this computer, after you review and start its launch commands. Off until you turn it on. Only the computer running CodeHarden can change these."
    >
      <SettingRow
        label="Factory app preview"
        help="When on, each factory merge fetches the merged branch into a separate preview copy, and you can start the app from the factory page. When off, a merge fetches nothing for the preview and it can't be started."
      >
        <Switch
          aria-label="Factory app preview"
          checked={factoryAppPreview}
          onCheckedChange={(v) => update({ harden: { factoryAppPreview: v } })}
        />
      </SettingRow>
      <SettingRow
        label="Move my checkout with each merge"
        help="When on, the preview also fast-forwards your own checkout of the default branch after each factory merge, if it is clean and on that branch. When off, only the preview's copy follows the merges."
      >
        <Switch
          aria-label="Move my checkout with each merge"
          checked={factoryCheckoutFollows}
          disabled={!factoryAppPreview}
          onCheckedChange={(v) => update({ harden: { factoryCheckoutFollows: v } })}
        />
      </SettingRow>
    </SettingsSection>
  );
}
