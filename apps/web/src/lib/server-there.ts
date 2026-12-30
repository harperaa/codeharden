/** No answer at all, or that of whatever stands before CodeDen (a tunnel) when it is gone. */
export const NO_ANSWER: ReadonlySet<number> = new Set([0, 502, 503, 504]);

const ANSWERS_WITHIN_MS = 5_000;
const ASK_AGAIN_MS = 2_000;

/** Whether CodeDen's server answers at all right now. */
export async function isServerThere(): Promise<boolean> {
  try {
    const signal = AbortSignal.timeout(ANSWERS_WITHIN_MS);
    const answer = await fetch("/api/health", { cache: "no-store", signal });
    return !NO_ANSWER.has(answer.status);
  } catch {
    return false;
  }
}

/** Resolves once the server answers again; throws when `signal` ends the wait. */
export async function untilServerThere(signal: AbortSignal): Promise<void> {
  while (!(await isServerThere())) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  await askAgainForStyles();
}

/** Browsers keep an empty stylesheet, or none, for one that didn't arrive. */
function hasNothing({ sheet }: HTMLLinkElement): boolean {
  try {
    return !sheet?.cssRules.length;
  } catch {
    return true;
  }
}

/**
 * Code loaded on demand asks for its stylesheet once per page: one that failed is skipped the next
 * time, and the part would come up without its looks. So those are asked for again here.
 */
export async function askAgainForStyles(): Promise<void> {
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
  await Promise.all(
    links.filter(hasNothing).map(
      (link) =>
        new Promise<void>((resolve) => {
          const again = link.cloneNode() as HTMLLinkElement;
          again.addEventListener("load", () => resolve());
          again.addEventListener("error", () => resolve());
          link.replaceWith(again);
        }),
    ),
  );
}
