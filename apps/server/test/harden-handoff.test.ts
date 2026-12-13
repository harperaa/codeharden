import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HardenHandoffChanges,
  type HardenHandoffOptions,
  type HardenHandoffResult,
  type Session,
  StartSessionResponse,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { HandoffBook } from "../src/harden/sandboxes/handoff/book";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import { type Harness, startHarness, waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";

/**
 * Cloud sandboxes phase C10 end to end: a session on this computer continues in the scripted
 * sandbox and back again. Each time its uncommitted work goes into a `wip:` commit (after the
 * person said so), its branch is pushed (from the sandbox through the push rule), a new session
 * starts on the target from that branch with a brief, and the old one becomes read-only, linked,
 * its workspace released by the archive rule. A real home runner and the scripted backend's
 * in-process runner; the GitHub project's `origin` is a local bare repository.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

let h: Harness;
let base: string;
let bare: string;
let projectId: string;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "harden-handoff-"));
  bare = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  h = await startHarness({
    gitBroker: {
      cloneUrl: async () => bare,
      credentialFor: async () => undefined,
      credentialForProject: async () => undefined,
    },
  });
  // A GitHub project whose `origin` is the bare repository (pushes from here reach it).
  const work = join(base, "widgets");
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  git(work, "config", "user.name", "Test");
  git(work, "config", "user.email", "test@example.com");
  writeFileSync(join(work, "README.md"), "# widgets\n");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "initial");
  git(work, "remote", "add", "origin", "https://github.com/acme/widgets.git");
  const { project } = await h.server.services.projects.create({
    source: { type: "local", path: work },
  });
  expect(project.kind).toBe("github");
  projectId = project.id;
  git(work, "remote", "set-url", "origin", bare);
  git(work, "push", "-q", "origin", "main");
});
afterEach(async () => {
  await h.close();
  await fakeSandboxCloud.reset();
  await removeTree(base);
});

const repo = () => h.server.services.sessionRepo;
const session = (id: string): Session => repo().get(id);
const options = async (id: string) =>
  (await h.api("GET", `/harden/sandboxes/sessions/${id}/handoff`)).body as HardenHandoffOptions;
const firstMessage = (id: string) =>
  repo()
    .rootItems(session(id), ["user_message"])
    .flatMap((i) => (i.kind === "user_message" ? [i.input.text] : []))[0] ?? "";

async function idle(id: string): Promise<void> {
  await waitUntil(() => (session(id).status === "idle" ? true : undefined));
}

describe("continue on another place", () => {
  it("local → scripted sandbox → local: pushed, started with the brief, the old one read-only", async () => {
    const res = await h.api("POST", "/sessions", {
      projectId,
      provider: "fake",
      purpose: "Add a greeting",
      input: { text: "Add a greeting to the README" },
      hardenPlacement: "local",
    });
    const local = (StartSessionResponse.parse(res.body) as { sessionId: string }).sessionId;
    await idle(local);
    const here = session(local);
    const worktree = here.worktreePath as string;
    writeFileSync(join(worktree, "greeting.txt"), "hello\n");
    // No hook of the repository's runs for the handoff on this computer (fixes, minor 7): a
    // pre-push that refuses and a post-commit that would amend an unticked file in.
    writeFileSync(join(worktree, "notes.local"), "not ticked\n");
    const hooks = join(
      git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      "hooks",
    );
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    writeFileSync(
      join(hooks, "post-commit"),
      "#!/bin/sh\ngit add notes.local && git commit -q --amend --no-edit --no-verify\n",
      { mode: 0o755 },
    );
    const created = vi.spyOn(HandoffBook.prototype, "created");

    const offered = await options(local);
    expect(offered.blocked).toBeNull();
    expect(offered.targets.find((t) => t.backend === "fake-sandbox")).toMatchObject({
      available: true,
    });

    // Uncommitted work: asked about first, nothing changes on a refusal.
    const asked = await h.api("POST", `/harden/sandboxes/sessions/${local}/handoff`, {
      to: "fake-sandbox",
    });
    expect(asked.status).toBe(409);
    expect(() => git(bare, "rev-parse", "--verify", `refs/heads/${here.branch}`)).toThrow();

    // The person sees every path and confirms them; the commit takes exactly those.
    const listed = (
      await h.api("POST", `/harden/sandboxes/sessions/${local}/handoff/changes`, {
        to: "fake-sandbox",
      })
    ).body as HardenHandoffChanges;
    expect(listed.files.map((f) => f.path)).toEqual(["greeting.txt", "notes.local"]);
    const moved = await h.api("POST", `/harden/sandboxes/sessions/${local}/handoff`, {
      to: "fake-sandbox",
      uncommitted: "commit",
      fingerprint: listed.fingerprint,
      paths: ["greeting.txt"],
    });
    expect(moved.status).toBe(200);
    const result = moved.body as HardenHandoffResult;
    expect(result).toMatchObject({ status: "started", from: local, wipCommitted: true });
    expect(git(bare, "log", "-1", "--format=%s", `refs/heads/${here.branch}`)).toMatch(/^wip: /);
    expect(
      git(bare, "show", "--name-only", "--format=", `refs/heads/${here.branch}`).split("\n"),
    ).toEqual(["greeting.txt"]);
    const cloud = result.to.sessionId;
    // The start step wrote the new session's id into the book by the start's own id.
    expect(created).toHaveBeenCalledWith(expect.any(String), cloud);
    created.mockRestore();
    const sandboxes = h.server.services.sandboxes as HardenSandboxService;
    expect(sandboxes.placements.get(cloud)).toBe("fake-sandbox");
    const record = h.server.runners.list().find((r) => r.sessionId === cloud);
    expect(record?.backend).toBe("fake-sandbox");
    await idle(cloud);
    // The new session started from the pushed branch, with the brief.
    expect(existsSync(join(session(cloud).cwd, "greeting.txt"))).toBe(true);
    expect(session(cloud).branch).not.toBe(here.branch);
    expect(session(cloud).baseBranch).toBe(here.baseBranch);
    const brief = firstMessage(cloud);
    expect(brief).toContain("Continued from this computer on Scripted sandboxes");
    expect(brief).toContain("doesn't come along");
    expect(brief).toContain("Add a greeting to the README");
    // The old one is read-only and linked; the new one links back.
    expect(session(local).archivedAt).not.toBeNull();
    expect((await options(local)).continuedAs?.sessionId).toBe(cloud);
    expect((await options(cloud)).continuedFrom?.sessionId).toBe(local);
    const refused = await h.api("POST", `/sessions/${local}/messages`, {
      input: { text: "more" },
    });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("handed_off");

    // And back to this computer: the sandbox's push goes through the push rule.
    const clone = session(cloud).cwd;
    git(clone, "config", "user.name", "Test");
    git(clone, "config", "user.email", "test@example.com");
    writeFileSync(join(clone, "farewell.txt"), "bye\n");
    const box = h.server.runners.list().find((r) => r.sessionId === cloud)?.sandboxRef as string;
    const listedBack = (
      await h.api("POST", `/harden/sandboxes/sessions/${cloud}/handoff/changes`, { to: "local" })
    ).body as HardenHandoffChanges;
    expect(listedBack.files.map((f) => f.path)).toEqual(["farewell.txt"]);
    const back = await h.api("POST", `/harden/sandboxes/sessions/${cloud}/handoff`, {
      to: "local",
      uncommitted: "commit",
      fingerprint: listedBack.fingerprint,
      paths: ["farewell.txt"],
    });
    expect(back.status).toBe(200);
    const home = (back.body as HardenHandoffResult).to.sessionId;
    await idle(home);
    const tree = session(home).worktreePath as string;
    expect(existsSync(join(tree, "greeting.txt"))).toBe(true);
    expect(existsSync(join(tree, "farewell.txt"))).toBe(true);
    expect(firstMessage(home)).toContain("Continued from Scripted sandboxes on this computer");
    // The sandbox's session is read-only and its sandbox released by the archive rule: its
    // work is pushed, so it is removed.
    expect(session(cloud).archivedAt).not.toBeNull();
    await waitUntil(() => (fakeSandboxCloud.sandboxes.has(box) ? undefined : true));
    expect(git(bare, "log", "-1", "--format=%s", `refs/heads/${session(cloud).branch}`)).toMatch(
      /^wip: /,
    );
  });
});
