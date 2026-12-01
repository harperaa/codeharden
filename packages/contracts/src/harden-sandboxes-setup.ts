import { z } from "zod";

/**
 * A cloud backend's setup guide on Settings › Sandboxes (`docs/sandboxes.md`, "Set up Vercel
 * Sandbox"): numbered steps, each one line with the exact place or command, written by the
 * backend's driver. The page shows it while the backend isn't set up and behind a "Setup guide"
 * link afterwards; it renders whatever steps a backend gives and never knows which provider it is.
 */

/** A link to the provider's own documentation, opened in a new tab. Only `https:` addresses. */
export const CloudSetupLink = z.object({
  label: z.string().min(1).max(120),
  url: z.url({ protocol: /^https$/, error: "A setup link must be an https address" }).max(500),
});
export type CloudSetupLink = z.infer<typeof CloudSetupLink>;

/** One step: what to do in one line, the place or reason, and a command to copy when one helps. */
export const CloudSetupStep = z.object({
  title: z.string().min(1).max(200),
  /** Where it is done, or why, in a sentence or two. */
  detail: z.string().max(1000).nullable(),
  /** A command to copy; placeholders are written `<like-this>`. */
  command: z.string().max(300).nullable(),
  links: z.array(CloudSetupLink).max(4),
});
export type CloudSetupStep = z.infer<typeof CloudSetupStep>;

export const CloudSetupGuide = z.object({
  /** The guide's heading, e.g. "Set up Vercel Sandbox". */
  title: z.string().min(1).max(120),
  steps: z.array(CloudSetupStep).min(1).max(12),
});
export type CloudSetupGuide = z.infer<typeof CloudSetupGuide>;
