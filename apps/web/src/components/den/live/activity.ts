import type { Activity, ActivityKind as SeenKind } from "@/components/factory-view/scene/activity";
import type { ActivityKind } from "../model/engine";
import { activityWords } from "./act-words";

/** An agent's tool call as a world acts it out: what kind, and how heavy that kind of work is. */
const ACTS: Record<SeenKind, { kind: ActivityKind; weight: number }> = {
  edit: { kind: "edit", weight: 0.65 },
  run: { kind: "run", weight: 1 },
  read: { kind: "read", weight: 0.3 },
  search: { kind: "search", weight: 0.35 },
  web: { kind: "search", weight: 0.35 },
  think: { kind: "think", weight: 0.2 },
};

export function actOf(activity: Activity) {
  return { ...ACTS[activity.kind], ...activityWords(activity) };
}
