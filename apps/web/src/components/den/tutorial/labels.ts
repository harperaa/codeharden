import type { RepositoryVisibility } from "@codeden/contracts";

/** The answers a person can pick, worded once: on the button, and afterwards as what they said. */
export const LABELS = {
  agree: "Yes, let's build it",
  decline: "Not now",
  keepVision: "Looks good",
  create: (visibility: RepositoryVisibility, repository: string) =>
    `Create ${visibility} ${repository}`,
  onGithub: "Put it on GitHub",
  keepHere: "Keep it on this computer",
  use: (repository: string) => `Use ${repository}`,
  looked: "I've had a look",
  goDark: "Switch it for me",
  skipDark: "Skip this part",
  startAgain: "Start it again",
  startAllAgain: "Start them all again",
  leaveStopped: "Leave it stopped",
  leaveOnlyThis: "Leave only this one stopped",
  leaveAll: "Leave all stopped",
  gotIt: "Got it",
  startApp: "Start the app",
  keepSettings: "Keep my settings",
  offeredSettings: "Use the offered ones",
  startOver: "Start over",
  leave: "Leave the tutorial",
  finish: {
    keep: "Keep it running",
    stop: "Stop it",
    remove: "Remove it from CodeDen",
    real: "Set up a real project",
  },
} as const;
