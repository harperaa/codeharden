import type { DenWorldId, HomeView } from "@codeden/contracts";
import { WORLDS } from "@/components/den/worlds/registry";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Segmented, SettingRow, SettingsSection, useSettings } from "./settings-ui";

/** Which view opens first, and how the Den looks (§13): the same choice as setup's last step. */
export function FirstViewSettings() {
  const { settings, update } = useSettings();
  const { home, world, invitedAt } = settings.den;
  return (
    <SettingsSection title="First view">
      <SettingRow
        label="Open first"
        help="The full app, or the Den: one conversation with your factories around it."
      >
        <Segmented<HomeView>
          value={home}
          // Whoever chooses here needs no invitation to the Den on Home.
          onChange={(next) =>
            update({ den: { home: next, invitedAt: invitedAt ?? new Date().toISOString() } })
          }
          options={[
            { value: "full", label: "Full app" },
            { value: "den", label: "The Den" },
          ]}
        />
      </SettingRow>
      <SettingRow label="The Den's world" help={`${WORLDS.find((w) => w.id === world)?.line}.`}>
        <Select
          value={world}
          onValueChange={(next) => update({ den: { world: next as DenWorldId } })}
        >
          <SelectTrigger className="w-36" aria-label="The Den's world">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {WORLDS.map((w) => (
              <SelectItem key={w.id} value={w.id}>
                {w.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
    </SettingsSection>
  );
}
