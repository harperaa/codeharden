import type { HardenDecisionStyle } from "@codeden/contracts";
import { SettingsSection, useSettings } from "@/components/settings/settings-ui";
import { cn } from "@/lib/utils";

/** The two decision styles, in the order shown; the first is the default. */
export const DECISION_STYLES: { value: HardenDecisionStyle; label: string; help: string }[] = [
  {
    value: "resolve",
    label: "Resolve small things, bring me only large issues with a recommendation",
    help: "Project managers and the orchestrator settle wording, defaults, minor findings and follow-up fixes themselves, verify work before calling it done, and bring you only security or performance issues and steps only you can take, each with one recommendation.",
  },
  {
    value: "report_all",
    label: "Report everything",
    help: "They report as CodeDen's own instructions say, open items included.",
  },
];

/**
 * Settings › General: how the project managers and the orchestrator report to you
 * (`settings.harden.decisionStyle`). Applies to their conversations started or resumed after a
 * change.
 */
export function DecisionStyleSettingsSection() {
  const { settings, update } = useSettings();
  const current = settings.harden.decisionStyle;
  return (
    <SettingsSection
      title="Decision style"
      description="What project managers and the orchestrator bring to you. Either way, what you ask them for is a yes to all it takes (see Owner grants). Outside that, merges, releases, spending money and other steps that are yours stay with you. A change applies to conversations started after it, and to resumed ones on Claude Code, Codex and OpenCode; Start fresh applies it at once."
    >
      <fieldset className="space-y-2 px-4 py-3.5">
        <legend className="sr-only">Decision style</legend>
        {DECISION_STYLES.map((style) => {
          const selected = current === style.value;
          return (
            <label
              key={style.value}
              className={cn(
                "block cursor-pointer rounded-lg border px-3 py-2.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                selected
                  ? "border-foreground/40 bg-accent"
                  : "border-border hover:border-foreground/25",
              )}
            >
              <span className="flex items-center gap-2 text-[13.5px] font-medium">
                <input
                  type="radio"
                  name="harden-decision-style"
                  value={style.value}
                  checked={selected}
                  onChange={() => update({ harden: { decisionStyle: style.value } })}
                  className="size-3.5 shrink-0 accent-foreground"
                />
                {style.label}
              </span>
              <span className="mt-1 block pl-5.5 text-2xs leading-relaxed text-muted-foreground">
                {style.help}
              </span>
            </label>
          );
        })}
      </fieldset>
    </SettingsSection>
  );
}
