/**
 * Vercel Sandbox, the first real cloud backend (`docs/codeharden-cloud-sandboxes.md` §5, phase
 * C7): what the server, the page and the price table share about it. Facts are from the docs and
 * the published `@vercel/sandbox` type definitions read on 2026-11-28 (design §16); figures that
 * change (prices, pins) carry the date they were read. Imports nothing, so every other contract
 * module can use it.
 */

/**
 * The keychain entries of Vercel's credential (`HARDEN_SANDBOX_SECRET_KEYS` spreads them): an
 * access token, and the team and project it works in. Code that runs outside Vercel uses an
 * access token ("Use access tokens when VERCEL_OIDC_TOKEN is unavailable, such as in external
 * CI/CD systems or non-Vercel environments", the authentication page); an OIDC token from
 * `vercel env pull` lasts 12 hours and works as the token too (the live check uses one). The ids
 * aren't secret, but are kept beside the token so the page never shows any of the three back.
 */
export const HARDEN_VERCEL_SECRET_KEYS = [
  "harden.vercel.token",
  "harden.vercel.team-id",
  "harden.vercel.project-id",
] as const;

/** The `@vercel/sandbox` version the driver is tested with, installed on demand into `<home>/deps`. */
export const VERCEL_SANDBOX_SDK_VERSION = "5.0.0";

/**
 * The managed image the runner snapshot is made from: Ubuntu 26.04, x64, Node.js 24, git, sudo
 * (seen in the live check of 2026-11-28). Preferred to `universal` (the SDK's default), which
 * carries unpinned agent CLIs and more that the recipe doesn't control.
 */
export const VERCEL_RUNNER_BASE_IMAGE = "vercel/sandbox/node:24";

/** The agent CLIs and the browser the runner snapshot installs, pinned (read 2026-11-28). */
export const VERCEL_RUNNER_PINS = {
  claude: "@anthropic-ai/claude-code@2.1.332",
  codex: "@openai/codex@0.172.0",
  opencode: "opencode-ai@1.19.6",
} as const;

/**
 * Per-region Pro rates, US dollars: active CPU per hour, provisioned memory per GB-hour and data
 * transfer per GB (Enterprise's; Pro's transfer is "Included in Flat Rate CDN"). From the regional
 * table on https://vercel.com/docs/sandbox/pricing (page updated 2026-09-10, read 2026-11-28).
 * Creations ($0.60 per million) and snapshot storage ($0.08 per GB-month) are "billed at the same
 * rate in all regions". A region missing here isn't offered.
 */
export const VERCEL_REGION_RATES: readonly {
  id: string;
  label: string;
  cpuHour: number;
  memoryGbHour: number;
  transferGb: number;
}[] = [
  {
    id: "iad1",
    label: "Washington, D.C., USA",
    cpuHour: 0.128,
    memoryGbHour: 0.0212,
    transferGb: 0.15,
  },
  { id: "cle1", label: "Cleveland, USA", cpuHour: 0.128, memoryGbHour: 0.0212, transferGb: 0.15 },
  { id: "pdx1", label: "Portland, USA", cpuHour: 0.128, memoryGbHour: 0.0212, transferGb: 0.15 },
  {
    id: "sfo1",
    label: "San Francisco, USA",
    cpuHour: 0.177,
    memoryGbHour: 0.0294,
    transferGb: 0.15,
  },
  { id: "yul1", label: "Montreal, Canada", cpuHour: 0.147, memoryGbHour: 0.0243, transferGb: 0.15 },
  {
    id: "gru1",
    label: "São Paulo, Brazil",
    cpuHour: 0.221,
    memoryGbHour: 0.0366,
    transferGb: 0.22,
  },
  { id: "lhr1", label: "London, UK", cpuHour: 0.177, memoryGbHour: 0.0292, transferGb: 0.15 },
  { id: "dub1", label: "Dublin, Ireland", cpuHour: 0.168, memoryGbHour: 0.0278, transferGb: 0.15 },
  { id: "cdg1", label: "Paris, France", cpuHour: 0.177, memoryGbHour: 0.0292, transferGb: 0.15 },
  {
    id: "fra1",
    label: "Frankfurt, Germany",
    cpuHour: 0.184,
    memoryGbHour: 0.0304,
    transferGb: 0.15,
  },
  { id: "arn1", label: "Stockholm, Sweden", cpuHour: 0.16, memoryGbHour: 0.0266, transferGb: 0.15 },
  {
    id: "cpt1",
    label: "Cape Town, South Africa",
    cpuHour: 0.2,
    memoryGbHour: 0.0332,
    transferGb: 0.28,
  },
  { id: "bom1", label: "Mumbai, India", cpuHour: 0.14, memoryGbHour: 0.0232, transferGb: 0.2 },
  { id: "sin1", label: "Singapore", cpuHour: 0.16, memoryGbHour: 0.0266, transferGb: 0.16 },
  { id: "hkg1", label: "Hong Kong", cpuHour: 0.176, memoryGbHour: 0.0292, transferGb: 0.16 },
  { id: "hnd1", label: "Tokyo, Japan", cpuHour: 0.202, memoryGbHour: 0.0334, transferGb: 0.16 },
  { id: "kix1", label: "Osaka, Japan", cpuHour: 0.202, memoryGbHour: 0.0334, transferGb: 0.16 },
  {
    id: "icn1",
    label: "Seoul, South Korea",
    cpuHour: 0.169,
    memoryGbHour: 0.028,
    transferGb: 0.35,
  },
  { id: "syd1", label: "Sydney, Australia", cpuHour: 0.18, memoryGbHour: 0.0298, transferGb: 0.16 },
];

/** Where a sandbox runs when none is asked for ("The default region is iad1"). */
export const VERCEL_DEFAULT_REGION = "iad1";

/**
 * The sizes offered: 1 vCPU or an even count, 2 GB of memory per vCPU. Hobby allows up to 4 vCPUs,
 * Pro 8 (and Enterprise 32, not offered here).
 */
export const VERCEL_SIZES: readonly { vcpus: number; memoryMb: number }[] = [
  { vcpus: 1, memoryMb: 2048 },
  { vcpus: 2, memoryMb: 4096 },
  { vcpus: 4, memoryMb: 8192 },
  { vcpus: 8, memoryMb: 16384 },
];

/** The longest one run may last, by plan ("Max session duration"). */
export const VERCEL_MAX_RUN_MS = { hobby: 45 * 60_000, pro: 24 * 3_600_000 } as const;
