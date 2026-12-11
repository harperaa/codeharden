import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HARDEN_PACKAGE_NAME, HARDEN_VERSION, HardenPrepareStatus } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findImageSource } from "../src/execution/docker/image";
import { deadlineDriver } from "../src/harden/sandboxes/driver-deadline";
import { FakeSandboxDriver } from "../src/harden/sandboxes/drivers/fake";
import { VercelSandboxDriver } from "../src/harden/sandboxes/drivers/vercel/driver";
import { runnerRecipe } from "../src/harden/sandboxes/drivers/vercel/recipe";
import { SandboxesPageSettings } from "../src/harden/sandboxes/page-settings";
import {
  findRunnerBundle,
  RUNNER_BUNDLE_DIR,
  runnerBundleProblem,
  servingBuild,
} from "../src/harden/sandboxes/runner-bundle";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tmp(): string {
  const root = mkdtempSync(join(tmpdir(), "codeharden-runner-bundle-"));
  roots.push(root);
  return root;
}

function write(file: string, data = "x"): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}

const MANIFEST = JSON.stringify({
  name: "codeharden",
  version: "2026.1201.1514",
  dependencies: { "node-pty": "1.1.0" },
});

/** The npm package's layout: `dist/` with the bundle and the Dockerfile, `package.json` beside. */
function npmLayout(root: string): string {
  const dist = join(root, "dist");
  write(join(dist, "cli.js"), "cli");
  write(join(dist, "runner.js"), "runner");
  write(join(dist, "chunk-a.js"), "chunk");
  write(join(dist, "THIRD-PARTY-NOTICES.txt"), "notices");
  write(join(dist, "cli.js.map"), "map");
  write(join(dist, "docker", "Dockerfile"), "FROM node:24");
  write(join(dist, "web", "index.html"), "<html>");
  write(join(root, "package.json"), MANIFEST);
  return dist;
}

/** A CodeHarden checkout's markers (its workspace file and the CLI's and server's packages). */
function checkout(root: string): void {
  write(join(root, "pnpm-workspace.yaml"), "packages: []");
  write(join(root, "apps", "cli", "package.json"), MANIFEST);
  write(join(root, "apps", "server", "package.json"), "{}");
  write(join(root, "apps", "cli", "docker", "Dockerfile"), "FROM node:24");
}

describe("finding the runner bundle", () => {
  it("finds the npm package's own (upstream's lookup, next to the bundle)", () => {
    const dist = npmLayout(tmp());
    const found = findRunnerBundle({
      here: dist,
      upstream: () => findImageSource(dist),
      desktop: false,
    });
    expect(found.source?.distDir).toBe(dist);
    expect(found.build).toBe("package");
    expect(found.problem).toBeNull();
  });

  it("finds a built checkout's apps/cli/dist, from source and from the desktop app's dev bundle", () => {
    const root = tmp();
    checkout(root);
    npmLayout(join(root, "apps", "cli"));
    const fromSource = findRunnerBundle({
      here: join(root, "apps", "server", "src", "harden", "sandboxes"),
      upstream: () => findImageSource(join(root, "apps", "server", "src", "execution", "docker")),
    });
    expect(fromSource.source?.distDir).toBe(join(root, "apps", "cli", "dist"));
    expect(fromSource.build).toBe("checkout");
    // `pnpm desktop:dev`: the desktop app's own dist, upstream's lookup finds nothing there.
    const fromDesktop = findRunnerBundle({
      here: join(root, "apps", "desktop", "dist"),
      upstream: () => null,
      desktop: true,
    });
    expect(fromDesktop.source?.distDir).toBe(join(root, "apps", "desktop", "..", "cli", "dist"));
    expect(fromDesktop.build).toBe("checkout");
  });

  it("finds the desktop app's resources (app/runner-bundle, laid out as the npm package)", () => {
    const app = join(tmp(), "Resources", "app");
    write(join(app, "dist", "server.js"), "server");
    write(join(app, "dist", "runner.js"), "the desktop app's own runner");
    const dist = npmLayout(join(app, RUNNER_BUNDLE_DIR));
    const found = findRunnerBundle({
      here: join(app, "dist"),
      upstream: () => findImageSource(join(app, "dist")),
      desktop: true,
    });
    expect(found.source).toEqual({
      distDir: dist,
      dockerfile: join(dist, "docker", "Dockerfile"),
      packageJson: join(app, RUNNER_BUNDLE_DIR, "package.json"),
    });
    expect(found.build).toBe("desktop");
  });

  it("needs all four parts: a bundle without its Dockerfile is not one", () => {
    const app = join(tmp(), "app");
    const dist = npmLayout(join(app, RUNNER_BUNDLE_DIR));
    rmSync(join(dist, "docker"), { recursive: true });
    const found = findRunnerBundle({
      here: join(app, "dist"),
      upstream: () => null,
      desktop: true,
    });
    expect(found.source).toBeNull();
  });

  it("says which build has none, and what to do", () => {
    const root = tmp();
    checkout(root);
    const unbuilt = findRunnerBundle({
      here: join(root, "apps", "server", "src", "harden", "sandboxes"),
      upstream: () => null,
    });
    expect(unbuilt).toMatchObject({ source: null, build: "checkout" });
    expect(unbuilt.problem).toMatch(/development checkout of \S+ that has not been built/);
    expect(unbuilt.problem).toMatch(/run `pnpm build`, or use an installed/);

    const app = join(tmp(), "app", "dist");
    const desktop = findRunnerBundle({ here: app, upstream: () => null, desktop: true });
    expect(desktop).toMatchObject({ source: null, build: "desktop" });
    expect(desktop.problem).toMatch(/desktop app .*has no runner bundle/);
    expect(desktop.problem).toMatch(/install the current .* desktop release/);

    const pkg = findRunnerBundle({ here: app, upstream: () => null, desktop: false });
    expect(pkg).toMatchObject({ source: null, build: "package" });
    expect(pkg.problem).toContain(`reinstall the ${HARDEN_PACKAGE_NAME} package`);
  });

  it("names the build and its version in every message, never a developer command for an install", () => {
    expect(runnerBundleProblem("desktop", "2026.1201.1514")).toContain(
      "desktop app 2026.1201.1514",
    );
    expect(runnerBundleProblem("package", "2026.1201.1417")).toContain(
      `${HARDEN_PACKAGE_NAME} npm package 2026.1201.1417`,
    );
    expect(runnerBundleProblem("desktop", "1")).not.toContain("pnpm");
    expect(runnerBundleProblem("package", "1")).not.toContain("pnpm");
  });

  it("tells a checkout (even under the desktop app) from the app and the package", () => {
    const root = tmp();
    checkout(root);
    expect(servingBuild({ here: join(root, "apps", "desktop", "dist"), desktop: true })).toBe(
      "checkout",
    );
    // An unrelated pnpm workspace the package is installed in is not a checkout.
    const other = tmp();
    write(join(other, "pnpm-workspace.yaml"), "packages: []");
    const installed = join(other, "node_modules", "codeharden", "dist");
    expect(servingBuild({ here: installed, desktop: false })).toBe("package");
    expect(servingBuild({ here: installed, desktop: true })).toBe("desktop");
    // Nor is the package installed inside a workspace that has all of a checkout's markers.
    const inside = join(root, "node_modules", "codeharden", "dist");
    expect(servingBuild({ here: inside, desktop: false })).toBe("package");
  });
});

describe("the recipe from either layout", () => {
  it("has the same digest for the npm package and the desktop app when the files are the same", () => {
    const npm = npmLayout(join(tmp(), "package"));
    const desktop = npmLayout(join(tmp(), "app", RUNNER_BUNDLE_DIR));
    const fromNpm = runnerRecipe("2026.1201.1514", findImageSource(npm));
    const fromDesktop = runnerRecipe("2026.1201.1514", findImageSource(desktop));
    expect(fromNpm?.digest).toBeDefined();
    expect(fromDesktop?.digest).toBe(fromNpm?.digest);
    // Source maps and the web UI stay out of the image; the chunks go in.
    const paths = fromNpm?.files.map((f) => f.path) ?? [];
    expect(paths).toContain("codeden/dist/chunk-a.js");
    expect(paths.some((p) => p.endsWith(".map") || p.includes("web/"))).toBe(false);
    // A different bundle is a different snapshot.
    write(join(desktop, "chunk-a.js"), "changed");
    expect(runnerRecipe("2026.1201.1514", findImageSource(desktop))?.digest).not.toBe(
      fromNpm?.digest,
    );
  });

  it("is null without a bundle", () => {
    expect(runnerRecipe("2026.1201.1514", null)).toBeNull();
  });
});

const MISSING = {
  source: null,
  build: "desktop",
  problem: runnerBundleProblem("desktop", "2026.1201.1514"),
} as const;

describe("the Vercel driver in a build without a runner bundle", () => {
  it("says why before anything is asked of Vercel, and a preparation fails with the same words", async () => {
    const calls: string[] = [];
    const driver = new VercelSandboxDriver({
      root: tmp(),
      clients: new Proxy({} as never, {
        get: (_, op) => {
          calls.push(String(op));
          throw new Error("no provider call expected");
        },
      }),
      snapshots: () => ({ list: () => [], set: () => undefined }),
      bundle: () => MISSING,
    });
    expect(driver.prepareBlocked()).toBe(MISSING.problem);
    await expect(driver.prepare(() => undefined)).rejects.toThrow(MISSING.problem);
    expect(calls).toEqual([]);
  });

  it("is not blocked when the bundle is there", () => {
    const dist = npmLayout(tmp());
    const driver = new VercelSandboxDriver({
      root: tmp(),
      clients: {} as never,
      snapshots: () => ({ list: () => [], set: () => undefined }),
      bundle: () => ({ source: findImageSource(dist), build: "package", problem: null }),
    });
    expect(driver.prepareBlocked()).toBeNull();
  });
});

describe("the Sandboxes page's runner image", () => {
  function page(blocked: string | null) {
    const check = vi.fn(async () => ({ available: true, reason: null, fix: null }));
    const backend = {
      id: "vercel-sandbox",
      driver: { prepareBlocked: () => blocked },
      preparation: {
        view: () => ({
          backend: "vercel-sandbox",
          state: "idle",
          lines: [],
          startedAt: null,
          finishedAt: null,
          error: null,
          image: null,
        }),
      },
      prepare: vi.fn(async () => ({ image: "snap" })),
    };
    const settings = new SandboxesPageSettings({
      sandboxes: {
        cloud: { backend: async () => backend },
        readiness: { check },
        caps: { refusal: () => null },
      } as never,
      projects: () => [],
    });
    return { settings, check, backend };
  }

  it("shows which build serves it and why Prepare can't run, and refuses before any check or bill", async () => {
    const { settings, check, backend } = page(MISSING.problem);
    const status = HardenPrepareStatus.parse(await settings.prepareStatus("vercel-sandbox"));
    expect(status.blocked).toBe(MISSING.problem);
    expect(status.servedBy?.version).toBe(HARDEN_VERSION);
    // The tests run from the repository.
    expect(status.servedBy?.build).toBe("checkout");
    await expect(settings.prepare("vercel-sandbox")).rejects.toMatchObject({
      status: 409,
      code: "runner_bundle_missing",
      message: MISSING.problem,
    });
    expect(check).not.toHaveBeenCalled();
    expect(backend.prepare).not.toHaveBeenCalled();
  });

  it("prepares as before in a build with the bundle", async () => {
    const { settings, backend } = page(null);
    const status = await settings.prepare("vercel-sandbox");
    expect(status.blocked).toBeNull();
    expect(backend.prepare).toHaveBeenCalled();
  });
});

describe("the deadline wrapper", () => {
  it("passes a driver's reason not to prepare through", () => {
    const blocked = Object.assign(new FakeSandboxDriver(tmp()), {
      prepareBlocked: () => "no bundle here",
    });
    expect(deadlineDriver(blocked).prepareBlocked?.()).toBe("no bundle here");
    expect(deadlineDriver(new FakeSandboxDriver(tmp())).prepareBlocked).toBeUndefined();
  });
});
