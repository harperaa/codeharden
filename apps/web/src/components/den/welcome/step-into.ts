/** How long a picture takes to become the page. */
const GROW_MS = 560;

/**
 * Walks into a picture: it grows from where it stands until it fills the window, and what it
 * showed opens. At once for whoever prefers less motion.
 */
export async function stepInto(picture: HTMLElement | null, reduced: boolean): Promise<void> {
  if (!picture || reduced) return;
  const { left, top, width, height } = picture.getBoundingClientRect();
  Object.assign(picture.style, { position: "fixed", inset: "auto", zIndex: "60", margin: "0" });
  const { borderRadius } = getComputedStyle(picture);
  const growing = picture.animate(
    [
      {
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        height: `${height}px`,
        borderRadius,
      },
      { left: "0px", top: "0px", width: "100vw", height: "100dvh", borderRadius: "0px" },
    ],
    { duration: GROW_MS, easing: "cubic-bezier(0.65, 0, 0.2, 1)", fill: "forwards" },
  );
  await growing.finished.catch(() => {});
}

/** Fetches the Den's code while the picture grows, so nothing is left to load in between. */
export function prepareDen(router: { preloadRoute: (to: { to: "/den" }) => Promise<unknown> }) {
  void router.preloadRoute({ to: "/den" }).catch(() => {});
  void import("./introduction").catch(() => {});
}
