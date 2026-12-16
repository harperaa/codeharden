import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  HARDEN_FACTORY_PREVIEW_OFF,
  hardenFactoryCheckout,
  hardenFactoryPreviews,
} from "../src/harden/factory-preview";

/**
 * Upstream's factory app preview stays off in CodeHarden until a person turns it on, and never
 * moves the person's own checkout unless they turn that on too (`docs/harden/UPSTREAM-DEVIATIONS.md`).
 * The first tests use stand-ins of upstream's shapes; the last runs upstream's own preview and
 * checkout when the tree has them (upstream 0.12 on).
 */

const settings =
  (factoryAppPreview: boolean, factoryCheckoutFollows = false) =>
  () => ({
    factoryAppPreview,
    factoryCheckoutFollows,
  });

function standIn() {
  const calls: string[] = [];
  const previews = {
    merged(id: string) {
      calls.push(`merged ${id}`);
    },
    async act(id: string, request: { action: string }) {
      calls.push(`${request.action} ${id}`);
      return { phase: "idle" };
    },
  };
  return { previews, calls };
}

describe("the factory's app preview", () => {
  it("does nothing on a merge, and can't be started, until a person turns it on", async () => {
    const { previews, calls } = standIn();
    hardenFactoryPreviews(previews, settings(false));
    previews.merged("p1");
    for (const action of ["start", "refresh"]) {
      await expect(previews.act("p1", { action })).rejects.toMatchObject({
        status: 409,
        code: "preview_off",
        message: HARDEN_FACTORY_PREVIEW_OFF,
      });
    }
    await previews.act("p1", { action: "stop" });
    expect(calls).toEqual(["stop p1"]);
  });

  it("is upstream's once turned on", async () => {
    const { previews, calls } = standIn();
    hardenFactoryPreviews(previews, settings(true));
    previews.merged("p1");
    await previews.act("p1", { action: "start" });
    expect(calls).toEqual(["merged p1", "start p1"]);
  });

  it("leaves the person's checkout alone unless that is turned on too", async () => {
    let synced = 0;
    const checkout = {
      async syncOriginal(_target: never) {
        synced++;
        return "upstream's note";
      },
    };
    let follows = false;
    hardenFactoryCheckout(checkout, () => ({ factoryCheckoutFollows: follows }));
    expect(await checkout.syncOriginal(undefined as never)).toBeNull();
    expect(synced).toBe(0);
    follows = true;
    expect(await checkout.syncOriginal(undefined as never)).toBe("upstream's note");
    expect(synced).toBe(1);
  });
});

const previewUrl = new URL("../src/services/preview/preview.ts", import.meta.url);
const checkoutUrl = new URL("../src/services/preview/checkout.ts", import.meta.url);
const hasPreview = existsSync(fileURLToPath(previewUrl)) && existsSync(fileURLToPath(checkoutUrl));

describe.runIf(hasPreview)("upstream's own preview, guarded", () => {
  const project = {
    id: "p1",
    kind: "github",
    autonomyMode: "software_factory",
    archivedAt: null,
    remoteWarning: null,
    path: "work",
    github: { owner: "acme", repo: "app", defaultBranch: "main" },
  };

  async function upstream(appPreview: boolean, checkoutFollows: boolean) {
    const { FactoryPreviews } = await import(/* @vite-ignore */ previewUrl.href);
    const { Checkout } = await import(/* @vite-ignore */ checkoutUrl.href);
    const git: string[][] = [];
    const exec = async (_command: string, args: string[]) => {
      const [op, ...rest] = args.slice(4);
      git.push(args.slice(4));
      const stdout =
        op === "remote"
          ? "https://github.com/acme/app.git"
          : op === "symbolic-ref"
            ? "refs/heads/main"
            : op === "rev-parse" && rest.includes("@{upstream}")
              ? "refs/remotes/origin/main"
              : op === "rev-parse" && rest.includes("HEAD")
                ? "old"
                : op === "rev-parse"
                  ? "new"
                  : "";
      return { stdout, stderr: "", code: 0, timedOut: false, notFound: false, path: null };
    };
    const own = settings(appPreview, checkoutFollows);
    const checkout = hardenFactoryCheckout(new Checkout("home", exec), own);
    // Settles once the sync reached the person's checkout (closing earlier cancels the sync).
    let reached: () => void = () => {};
    const checkoutReached = new Promise<void>((resolve) => {
      reached = () => resolve();
    });
    const guarded = checkout.syncOriginal.bind(checkout);
    checkout.syncOriginal = async (target: unknown) => {
      try {
        return await guarded(target);
      } finally {
        reached();
      }
    };
    const previews = hardenFactoryPreviews(
      new FactoryPreviews({ get: () => project }, checkout),
      own,
    );
    return { previews, git, checkoutReached };
  }

  it("runs no git command for a merge while the preview is off", async () => {
    const { previews, git } = await upstream(false, false);
    // Unguarded, upstream's first git command (reading `origin`) runs before merged() returns.
    previews.merged("p1");
    await previews.close();
    expect(git).toEqual([]);
  });

  it("with the preview on, fetches but leaves the person's checkout alone", async () => {
    const { previews, git, checkoutReached } = await upstream(true, false);
    previews.merged("p1");
    await checkoutReached;
    await previews.close();
    expect(git.some((args) => args[0] === "fetch")).toBe(true);
    expect(git.some((args) => args[0] === "symbolic-ref" || args[0] === "merge")).toBe(false);
  });

  it("fast-forwards the person's checkout only when that is on too", async () => {
    const { previews, git, checkoutReached } = await upstream(true, true);
    previews.merged("p1");
    await checkoutReached;
    await previews.close();
    expect(git.filter((args) => args[0] === "merge")).toEqual([
      ["merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "new"],
    ]);
  });
});
