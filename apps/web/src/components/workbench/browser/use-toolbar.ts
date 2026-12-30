import { type BrowserTab, DEFAULT_ATTACHMENT_LIMIT_MB } from "@codeden/contracts";
import { type RefObject, useEffect, useState } from "react";
import { toast } from "sonner";
import { filesToAttachments } from "@/components/composer/attachments";
import { useClient } from "@/lib/api";
import { platform } from "@/lib/platform";
import { useSnapshotData } from "@/lib/queries";
import { useViewport } from "@/lib/viewport";
import { useComposerStore } from "@/stores/composer";
import type { FrameMessage, SessionBrowser } from "./use-session-browser";

/** Below this width (CSS pixels) the toolbar keeps the address bar and moves the rest to its menu. */
const COMPACT_WIDTH = 440;
/** From this width the agent's latest action fits next to a readable address. */
const ROOMY_WIDTH = 600;
/** A page that loads faster than this doesn't show as loading, so the toolbar never flickers. */
const LOADING_DELAY_MS = 200;

/**
 * How much the toolbar can show: `compact` has no room for its optional buttons (a narrow panel,
 * or touch sizes), `roomy` has enough for words.
 */
export function useToolbarRoom(ref: RefObject<HTMLElement | null>): "compact" | "normal" | "roomy" {
  const { coarse } = useViewport();
  const [room, setRoom] = useState<"compact" | "normal" | "roomy">("normal");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      // A hidden panel measures 0: keep what it was.
      const width = el.clientWidth;
      if (width > 0)
        setRoom(width < COMPACT_WIDTH ? "compact" : width < ROOMY_WIDTH ? "normal" : "roomy");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return coarse ? "compact" : room;
}

/** `loading`, once it has lasted a moment. */
export function useShownLoading(loading: boolean): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!loading) return setShown(false);
    const timer = setTimeout(() => setShown(true), LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loading]);
  return shown;
}

/** This machine by name or number: traffic to it never leaves it, whatever the scheme. */
const LOOPBACK = /^(?:localhost|.+\.localhost|127\.0\.0\.1|\[::1\])$/i;

/**
 * An address the way it shows at rest, without a scheme that says nothing: `https://`, and
 * `http://` on this machine. Plain `http://` anywhere else stays, because it means the connection
 * isn't private, and so does every other scheme.
 */
export function shortAddress(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const quiet =
    parsed.protocol === "https:" || (parsed.protocol === "http:" && LOOPBACK.test(parsed.hostname));
  // `https://localhost:5173@evil.example/` goes to evil.example: never dress that up.
  if (!quiet || parsed.username || parsed.password) return url;
  return url.replace(/^https?:\/\//i, "").replace(/^([^/?#]+)\/$/, "$1");
}

/** The address when it is a page any browser can open (not `about:blank` or a `data:` page). */
export function webAddress(url: string | undefined): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null;
}

/** A tab nothing was opened in yet. A page can write into `about:blank` too, and title it. */
export const isBlankTab = (tab: BrowserTab) => tab.url === "about:blank" && !tab.title;

function fileOf(base64: string, mediaType: string): File {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new File([bytes], `page.${mediaType === "image/png" ? "png" : "jpg"}`, {
    type: mediaType,
  });
}

/** The page as this panel shows it: a capture of the native view, or the newest frame. */
async function pagePicture(
  sessionId: string,
  browser: SessionBrowser,
  native: boolean,
): Promise<File | null> {
  if (native) {
    const url = (await platform.nativeBrowser?.capture(sessionId)) ?? "";
    const [, mediaType, data] = /^data:(image\/[a-z]+);base64,(.+)$/s.exec(url) ?? [];
    return mediaType && data ? fileOf(data, mediaType) : null;
  }
  let frame: FrameMessage | undefined;
  // A new listener gets the newest frame at once.
  browser.onFrame((f) => {
    frame = f;
  })();
  return frame ? fileOf(frame.data, frame.mediaType) : null;
}

/** Attach a picture of the page to the session's message, ready to write about. */
export function useSendScreenshot(sessionId: string, browser: SessionBrowser, native: boolean) {
  const client = useClient();
  const { sheetPanels } = useViewport();
  const limitMb = useSnapshotData(
    (s) => s.settings.attachments.maxFileMb,
    DEFAULT_ATTACHMENT_LIMIT_MB,
  );
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    try {
      const picture = await pagePicture(sessionId, browser, native);
      if (!picture) throw new Error("The page hasn't been drawn yet. Try again in a moment.");
      const { attachments, failed } = await filesToAttachments([picture], limitMb, (file) =>
        client.uploadAttachment(file),
      );
      if (attachments.length === 0) {
        throw new Error(failed[0]?.message ?? `It is bigger than ${limitMb} MB.`);
      }
      const composer = useComposerStore.getState();
      composer.addAttachments(sessionId, attachments);
      // On phones and tablets the panel covers the message box, so say where the picture went.
      if (sheetPanels) toast.success("Screenshot added to your message");
      else composer.focus();
    } catch (error) {
      toast.error("Couldn't add the screenshot", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSending(false);
    }
  };
  return { send, sending };
}
