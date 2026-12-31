import type { Control } from "./control";
import { APP_CONTROLS } from "./controls-app";
import { AUTOMATION_CONTROLS } from "./controls-automation";
import { PROJECT_CONTROLS } from "./controls-project";
import { WORK_CONTROLS } from "./controls-work";

/** Every control a manager can use for the owner. */
export const CONTROLS: readonly Control[] = [
  ...APP_CONTROLS,
  ...PROJECT_CONTROLS,
  ...AUTOMATION_CONTROLS,
  ...WORK_CONTROLS,
];

export const controlNamed = (name: string) => CONTROLS.find((c) => c.name === name);
