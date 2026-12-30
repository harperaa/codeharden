import { platform } from "@/lib/platform";

/** The app is a small one, so in a browser it gets a small window beside the Den. */
const WINDOW = "codeden-tutorial-app";
const [WIDTH, HEIGHT] = [460, 820];

const onThisComputer = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);

/**
 * Shows the tutorial's app beside the Den, or says why it can't. The window stays open and reloads
 * by itself when a change is merged (`dev-server.mjs`).
 */
export function openApp(url: string | null): string | null {
  if (!url) return "The app is starting. Give it a moment, then open it again.";
  if (platform.capabilities.osIntegration) {
    platform.openExternal(url);
    return null;
  }
  if (!onThisComputer())
    return "The app runs on the computer CodeDen is on, so you can only open it there. You can ask for a change from here all the same.";
  const left = Math.max(0, window.screenX + window.outerWidth - WIDTH - 40);
  const shown = window.open(
    "",
    WINDOW,
    `popup,width=${WIDTH},height=${HEIGHT},left=${left},top=${window.screenY + 60}`,
  );
  if (!shown) {
    platform.openExternal(url);
    return null;
  }
  try {
    // Agents write this page, so it gets no way back to this one.
    shown.opener = null;
  } catch {
    // It shows the app already, and was cut loose when it opened.
  }
  shown.location.href = url;
  shown.focus();
  return null;
}
