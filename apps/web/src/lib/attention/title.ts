/**
 * The tab title cue: while the tab is in the background and an agent waits on the user, the
 * title alternates between the usual "(N) CodeDen" and "(N) ⏳ Waiting on you · CodeDen". The
 * unread count stays in both. When flashing stops the usual title comes back.
 */

import { HARDEN_PRODUCT_NAME } from "@codeden/contracts";

/** The page's name: the fork's product name, as in `index.html` (`scripts/harden/web-identity.mjs`). */
export const APP_TITLE = HARDEN_PRODUCT_NAME;
export const WAITING_TITLE = `⏳ Waiting on you · ${APP_TITLE}`;
export const TITLE_FLASH_MS = 1500;

/** "(3) CodeDen", or the bare title with nothing open. */
export function countedTitle(count: number, title: string = APP_TITLE): string {
  return count > 0 ? `(${count}) ${title}` : title;
}

export interface TitleState {
  /** Open inbox items, shown as "(N)". */
  count: number;
  /** Alternate with the waiting title. */
  flashing: boolean;
}

export interface TitleFlasher {
  update(state: TitleState): void;
  /** Stop flashing and put the usual title back. */
  stop(): void;
}

export interface TitleFlasherOptions {
  doc?: Document;
  intervalMs?: number;
  /** The page's own title, which the count and the cue go with. */
  title?: string;
}

export function createTitleFlasher(opts: TitleFlasherOptions = {}): TitleFlasher {
  const doc = opts.doc ?? document;
  const intervalMs = opts.intervalMs ?? TITLE_FLASH_MS;
  const title = opts.title ?? APP_TITLE;
  let timer: ReturnType<typeof setInterval> | null = null;
  let showWaiting = false;
  let count = 0;

  const render = () => {
    doc.title = countedTitle(count, showWaiting ? WAITING_TITLE : title);
  };

  const stop = () => {
    // Only touch the title if we changed it: otherwise the badge owns it.
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
    showWaiting = false;
    render();
  };

  return {
    update(state) {
      count = state.count;
      if (!state.flashing) return stop();
      if (timer === null) {
        showWaiting = true;
        timer = setInterval(() => {
          showWaiting = !showWaiting;
          render();
        }, intervalMs);
      }
      render();
    },
    stop,
  };
}
