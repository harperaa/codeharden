import type { DenWorldId } from "@codeden/contracts";
import { useState } from "react";
import { Switch } from "@/components/ui/switch";
import type { WorldSetting } from "../model/engine";
import { list } from "../model/words";
import { TutorialSetting } from "../tutorial/tutorial-setting";
import type { Instead } from "../use-world";
import { WORLDS } from "../worlds/registry";
import { Factories } from "./factories";
import { InsteadNote } from "./instead-note";
import { WorldPicker } from "./world-picker";

export interface DenSettingsProps {
  world: DenWorldId | "plain";
  onWorld: (world: DenWorldId) => void;
  instead?: Instead | null;
  worldSettings: WorldSetting[];
  /** The introduction's example: it has no factories of the person's to set up. */
  example?: boolean;
  onReplay?: () => void;
  closePanel?: () => void;
  /** The one factory the Den shows; null: all of them. */
  factory?: string | null;
}

/** What the cog holds, in this order: the world, its own switches, the factories, the tutorials. */
export function DenSettings({
  world,
  onWorld,
  instead,
  worldSettings,
  example = false,
  onReplay,
  closePanel,
  factory = null,
}: DenSettingsProps) {
  /** One factory's whole settings fill the panel; everything else waits behind "Back". */
  const [all, setAll] = useState(false);
  const silent = WORLDS.find((w) => w.id === world && !w.sound);
  return (
    <div className="space-y-7">
      {!all && instead && <InsteadNote key={instead.why} instead={instead} />}
      {!all && <WorldPicker world={world} onChoose={onWorld} />}
      {!all && worldSettings.length > 0 && (
        <div className="space-y-3">
          {worldSettings.map((setting) => (
            <WorldSwitch key={`${world}:${setting.id}`} setting={setting} />
          ))}
        </div>
      )}
      {!all && silent && (
        // Nobody should have to look for a switch that this world doesn't have.
        <div>
          <span className="block text-sm font-medium">Sound</span>
          <span className="block text-xs text-muted-foreground">
            {silent.name} is silent. {list(WORLDS.filter((w) => w.sound).map((w) => w.name))} can be
            heard.
          </span>
        </div>
      )}
      {!example && <Factories all={all} onAll={setAll} only={factory} />}
      {!all && onReplay && (
        <button
          type="button"
          className="min-h-10 w-full rounded-lg text-sm text-muted-foreground hover:text-foreground"
          onClick={onReplay}
        >
          Show the introduction again
        </button>
      )}
      {!all && !example && closePanel && <TutorialSetting onDone={closePanel} />}
    </div>
  );
}

function WorldSwitch({ setting }: { setting: WorldSetting }) {
  const [on, setOn] = useState(() => setting.get());
  const id = `den-setting-${setting.id}`;
  return (
    <div className="flex min-h-10 items-center justify-between gap-4">
      <label htmlFor={id} className="min-w-0">
        <span className="block text-sm font-medium">{setting.label}</span>
        {setting.hint && (
          <span className="block text-xs text-muted-foreground">{setting.hint}</span>
        )}
      </label>
      <Switch
        id={id}
        checked={on}
        onCheckedChange={(next) => {
          setting.set(next);
          setOn(setting.get());
        }}
      />
    </div>
  );
}
