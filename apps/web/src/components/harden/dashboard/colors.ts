import type { DashboardBand } from "@codeden/contracts";

/**
 * The gauges' colours, one scale for both scores: colour means "how safe", blue the safest and
 * red the least (`dashboardBand`). Each step reaches 3:1 against the card in its theme (a test
 * computes it); the number and a word always go with it, so colour is never the only signal.
 */
export const BAND_HEX: Record<DashboardBand, { light: string; dark: string }> = {
  blue: { light: "#2563eb", dark: "#60a5fa" },
  green: { light: "#15803d", dark: "#4ade80" },
  yellow: { light: "#a16207", dark: "#facc15" },
  orange: { light: "#ea580c", dark: "#fb923c" },
  red: { light: "#991b1b", dark: "#f87171" },
};

/** The cards the gauges sit on (`--card` in `index.css`, as hex). */
export const CARD_HEX = { light: "#ffffff", dark: "#1d1f26" } as const;

/** Tailwind classes that set `currentColor` to the band's colour in each theme. */
export const BAND_CLASS: Record<DashboardBand, string> = {
  blue: "text-[#2563eb] dark:text-[#60a5fa]",
  green: "text-[#15803d] dark:text-[#4ade80]",
  yellow: "text-[#a16207] dark:text-[#facc15]",
  orange: "text-[#ea580c] dark:text-[#fb923c]",
  red: "text-[#991b1b] dark:text-[#f87171]",
};

/** WCAG contrast ratio of two `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}
