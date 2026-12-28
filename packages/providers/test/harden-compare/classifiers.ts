import path from "node:path";
import { HARDEN_PREVIEW_APP_HOME_ENV } from "@codeden/contracts";
import type { RiskContext } from "../../src/policy/risk";
import type { Case, Verdict } from "./cases";
import type { Judge } from "./compare";
import { type CompareContext, contextFor, fill } from "./contexts";

/**
 * CodeHarden: a real classifier as the comparison's `Judge`. The base branch's classifier and the
 * head's are separate copies of `src/` with module state of their own (the way they look on disk),
 * so each gets its fake disk and its context the same way, here.
 *
 * The classifier reads three things from the process rather than from its context: the platform
 * (it follows links on disk only for paths of the machine it runs on), the prod preview's app
 * home, and the disk. For one judgement, `process.platform` is set to the context's, the preview's
 * variable to the context's (or removed), and the disk is a fake (`lookWith`) that knows only the
 * case's links. All three are put back after each judgement, which is synchronous. So the verdicts
 * don't depend on the machine, and nothing outside the fake is looked at.
 */

/** What the comparison uses of `src/policy/risk.ts`. */
export interface RiskModule {
  classifyCommand(command: string, ctx: RiskContext): Verdict;
  classifyRead(target: string, ctx: RiskContext): Verdict;
  classifyWrite(target: string, ctx: RiskContext): Verdict;
  classifyGlob(pattern: string, base: string | undefined, ctx: RiskContext): Verdict;
}

/** The fake disk's answers, the same shape as `src/harden/disk-looks.ts`' `Look`. */
type Look = { kind: "link"; target: string } | { kind: "entry" };

/** What the comparison uses of `src/harden/disk-looks.ts`, when the branch has it. */
export interface LooksModule {
  lookWith(use: (path: string) => Look): () => void;
}

/** The same path as the classifier will name it: the platform's separators, folded where it folds. */
function key(target: string, platform: CompareContext["platform"]): string {
  const api = platform === "win32" ? path.win32 : path.posix;
  const normal = api.normalize(platform === "win32" ? target.replace(/\//g, "\\") : target);
  const trimmed = normal.length > 1 ? normal.replace(/[\\/]+$/, "") : normal;
  return platform === "linux" ? trimmed : trimmed.toLowerCase();
}

/** A looker that reports the case's links and an ordinary entry everywhere else. */
function fakeDisk(kase: Case, context: CompareContext): (target: string) => Look {
  const links = new Map<string, string>();
  for (const [at, to] of Object.entries(kase.links ?? {})) {
    links.set(key(fill(at, context), context.platform), fill(to, context));
  }
  return (target) => {
    const to = links.get(key(target, context.platform));
    return to === undefined ? { kind: "entry" } : { kind: "link", target: to };
  };
}

/** Runs `judge` with the process looking like the context's machine, then puts it back. */
function asOn<T>(context: CompareContext, judge: () => T): T {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const preview = process.env[HARDEN_PREVIEW_APP_HOME_ENV];
  Object.defineProperty(process, "platform", { value: context.platform, configurable: true });
  if (context.previewAppHome) process.env[HARDEN_PREVIEW_APP_HOME_ENV] = context.previewAppHome;
  else delete process.env[HARDEN_PREVIEW_APP_HOME_ENV];
  try {
    return judge();
  } finally {
    if (platform) Object.defineProperty(process, "platform", platform);
    if (preview === undefined) delete process.env[HARDEN_PREVIEW_APP_HOME_ENV];
    else process.env[HARDEN_PREVIEW_APP_HOME_ENV] = preview;
  }
}

/** One case's verdict from `risk`, with `looks`' disk replaced by the case's fake one. */
export function judgeWith(risk: RiskModule, looks: LooksModule): Judge {
  return (kase, context) => {
    const restore = looks.lookWith(fakeDisk(kase, context));
    try {
      return asOn(context, () => {
        const ctx = contextFor(kase, context);
        const input = fill(kase.input, context);
        switch (kase.kind) {
          case "command":
            return risk.classifyCommand(input, ctx);
          case "read":
            return risk.classifyRead(input, ctx);
          case "write":
            return risk.classifyWrite(input, ctx);
          case "glob":
            return risk.classifyGlob(input, undefined, ctx);
        }
      });
    } finally {
      restore();
    }
  };
}
