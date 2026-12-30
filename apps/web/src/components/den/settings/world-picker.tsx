import type { DenWorldId } from "@codeden/contracts";
import { cn } from "cn";
import { Check } from "lucide-react";
import { WORLDS } from "../worlds/registry";

/**
 * Chooses the Den's world: the four by name with a line about each. The choice shows at once,
 * and keeps the conversation and what is typed in the message field.
 */
export function WorldPicker({
  world,
  onChoose,
}: {
  world: DenWorldId | "plain";
  onChoose: (world: DenWorldId) => void;
}) {
  return (
    <fieldset data-testid="den-world-picker">
      <legend className="mb-2 text-sm font-medium">World</legend>
      <div className="space-y-1" data-part="worlds">
        {WORLDS.map((w) => (
          <label
            key={w.id}
            className={cn(
              "flex min-h-14 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-muted/60 has-focus-visible:ring-2 has-focus-visible:ring-ring",
              w.id === world && "bg-muted",
            )}
          >
            <input
              type="radio"
              name="den-world"
              value={w.id}
              checked={w.id === world}
              onChange={() => onChoose(w.id)}
              className="sr-only"
            />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{w.name}</span>
              <span className="block text-xs text-muted-foreground">{w.line}</span>
            </span>
            {w.id === world && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
