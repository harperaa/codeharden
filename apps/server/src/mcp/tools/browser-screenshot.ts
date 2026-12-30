import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isRemoteRunner, runnerForSession } from "../../services/runner-port";
import { browserAgent } from "../browser-agent";
import { defineTool, ToolError, ToolOutput } from "../define";
import { postSharedArtifact } from "../transcript";
import { ref } from "./browser";

/** Largest screenshot also returned to the agent as an image (bigger ones: path only). */
const MAX_INLINE_BYTES = 4 * 1024 * 1024;
/**
 * Tallest image returned to the agent (CSS pixels). Models refuse much bigger ones, the stricter
 * the more images a conversation holds, and scale a very tall one down until it can't be read.
 */
const MAX_INLINE_HEIGHT = 3_000;

/**
 * `browser_screenshot` (§12.2): a PNG of the viewport, the full page or one element. It is
 * always saved as a `screenshot` artifact; `share: true` also shows it in the chat, and the
 * image is returned to the agent so it can see the page.
 */
export const browserScreenshot = defineTool({
  name: "browser_screenshot",
  description:
    "Take a PNG screenshot of your browser's page (viewport, `fullPage`, or one element by `ref`). It is saved as an artifact and returned to you as an image. Pass `share: true` to show it to the user in the chat (do this for screenshots that prove or illustrate your work). Of a page taller than 3,000 px you see the top; the saved file has all of it.",
  roles: ["agent"],
  scope: "session",
  input: z.object({
    fullPage: z.boolean().optional(),
    ref: ref.optional().describe("Element ref from browser_snapshot to capture just that element"),
    tabId: z.string().min(1).max(100).optional(),
    share: z.boolean().optional().describe("Also show the screenshot in the chat"),
    caption: z.string().max(1_000).optional().describe("Caption shown with a shared screenshot"),
    returnImage: z
      .boolean()
      .optional()
      .describe("Return the image to you (default true); false returns only the file path"),
  }),
  handler: async (input, ctx) => {
    const { services, sessionId } = ctx;
    const session = services.sessionRepo.get(sessionId);
    // A runner that doesn't share this disk sends the PNG back instead of writing a path here.
    const remote = isRemoteRunner(runnerForSession(services, sessionId));
    const incoming = join(services.paths.artifacts, ".incoming");
    if (!remote) mkdirSync(incoming, { recursive: true });
    const tmp = join(incoming, `${randomUUID()}.png`);
    try {
      const shot = await services.browser.agentCommand({
        name: "browser.screenshot",
        sessionId,
        ...(await browserAgent(ctx)),
        ...(remote ? {} : { path: tmp }),
        fullPage: input.fullPage,
        ref: input.ref,
        tabId: input.tabId,
        previewHeight: MAX_INLINE_HEIGHT,
      });
      const bytes = remote ? Buffer.from(shot.data ?? "", "base64") : readFileSync(tmp);
      if (bytes.length === 0) throw new ToolError("The runner returned no screenshot");
      const artifact = services.artifacts.save({
        bytes,
        name: `screenshot-${new Date().toISOString().replace(/[:.]/g, "-")}.png`,
        mediaType: "image/png",
        kind: "screenshot",
        projectId: session.projectId,
        sessionId,
      });
      if (input.share) postSharedArtifact(services, sessionId, artifact, input.caption);
      const file = services.artifacts.filePath(artifact);
      const viewport = !input.fullPage && !input.ref;
      const text = [
        `Screenshot ${shot.width}x${shot.height} saved as artifact ${artifact.id}${input.share ? " and shared in the chat" : ""}.`,
        // The stored file is on this machine: a sandboxed agent can't open it, only its id.
        ...(remote ? [] : [`File: ${file}`]),
        ...(viewport
          ? [
              `Viewport ${shot.width}x${shot.height} CSS pixels: use these image coordinates with browser_mouse.`,
            ]
          : []),
      ];
      if (input.returnImage === false) return new ToolOutput(text.join("\n"));
      const { image, note } = inlineImage(shot, bytes);
      return new ToolOutput(
        [...text, ...(note ? [note] : [])].join("\n"),
        image ? [{ data: image, mediaType: "image/png" }] : [],
      );
    } finally {
      if (!remote) rmSync(tmp, { force: true });
    }
  },
});

/** The image the agent gets, and what to tell it when that isn't the whole screenshot. */
function inlineImage(
  shot: { width: number; height: number; preview?: { data: string; height: number } },
  bytes: Buffer,
): { image?: string; note?: string } {
  if (shot.height > MAX_INLINE_HEIGHT) {
    const rest =
      "To see the rest, scroll with browser_mouse and take viewport screenshots, or capture one element by `ref`.";
    if (!shot.preview || shot.preview.data.length > MAX_INLINE_BYTES) {
      return { note: `It is too tall to show you. ${rest}` };
    }
    return {
      image: shot.preview.data,
      note: `The image here is the top ${shot.preview.height} of ${shot.height} pixels. ${rest}`,
    };
  }
  if (bytes.length > MAX_INLINE_BYTES) {
    const size = Math.round(bytes.length / 1024 / 1024);
    return {
      note: `It is too big to show you (${size} MB). Take a viewport screenshot, or one element by \`ref\`.`,
    };
  }
  return { image: bytes.toString("base64") };
}
