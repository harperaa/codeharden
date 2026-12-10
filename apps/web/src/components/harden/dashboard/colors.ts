import type { DashboardBand } from "@codeden/contracts";

/**
 * The gauges' colours, one scale for both scores: colour means "how safe", blue the safest and
 * red the least (`dashboardBand`). Each step reaches 3:1 against the card in its theme (a test
 * computes it); the number and a word always go with it, so colour is never the only signal.
 */
export const BAND_HEX: Record<DashboardBand, { light: string; dark: string }> = {
  blue: { light: "#2563eb", dark: "#60a5fa" },
  green: { light: "#15803d", dark: "#4ade80" },
  // A golden yellow, not the brown of #a16207: the yellowest hue that still reaches 3:1 on white,
  // well apart from the orange step.
  yellow: { light: "#b58a00", dark: "#facc15" },
  orange: { light: "#ea580c", dark: "#fb923c" },
  red: { light: "#991b1b", dark: "#f87171" },
};

/** The cards the gauges sit on (`--card` in `index.css`, as hex). */
export const CARD_HEX = { light: "#ffffff", dark: "#1d1f26" } as const;

/** Tailwind classes that set `currentColor` to the band's colour in each theme. */
export const BAND_CLASS: Record<DashboardBand, string> = {
  blue: "text-[#2563eb] dark:text-[#60a5fa]",
  green: "text-[#15803d] dark:text-[#4ade80]",
  yellow: "text-[#b58a00] dark:text-[#facc15]",
  orange: "text-[#ea580c] dark:text-[#fb923c]",
  red: "text-[#991b1b] dark:text-[#f87171]",
};

/** The legend's steps, safest first, with what each means for either score. */
export const BAND_LEGEND: ReadonlyArray<{ band: DashboardBand; confidence: string; risk: string }> =
  [
    { band: "blue", confidence: "80–100", risk: "0–19" },
    { band: "green", confidence: "60–79", risk: "20–39" },
    { band: "yellow", confidence: "40–59", risk: "40–59" },
    { band: "orange", confidence: "20–39", risk: "60–79" },
    { band: "red", confidence: "0–19", risk: "80–100" },
  ];

/** The hue of a `#rrggbb` colour, in degrees (0 red, 60 yellow, 120 green). */
export function hueOf(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const d = max - min;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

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
