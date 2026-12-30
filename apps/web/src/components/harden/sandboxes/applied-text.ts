import type { HardenPolicyApplied } from "@codeden/contracts";

/**
 * What a changed policy did to the sandboxes it applies to (C8), in a sentence: "Applied to 2
 * running sandboxes now, saved for 1 stopped sandbox." Null when it touched none.
 */
export function appliedText(applied: HardenPolicyApplied | undefined): string | null {
  if (!applied) return null;
  const parts: string[] = [];
  const n = (count: number, what: string) => `${count} ${what} sandbox${count === 1 ? "" : "es"}`;
  if (applied.running > 0) parts.push(`applied to ${n(applied.running, "running")} now`);
  if (applied.stopped > 0) parts.push(`saved for ${n(applied.stopped, "stopped")}`);
  if (applied.failed.length > 0) {
    const stopped = applied.failed.filter((f) => f.stopped).length;
    parts.push(
      `${applied.failed.length} couldn't be changed${stopped > 0 ? ` (${stopped} stopped so none keeps the old policy)` : ""}`,
    );
  }
  if (parts.length === 0) return null;
  const text = parts.join(", ");
  return `${text[0]?.toUpperCase()}${text.slice(1)}.`;
}
