import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type HardenHandoffChanges,
  ListHardenHandoffChanges,
  StartHardenHandoff,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenLooksLikeCredential } from "../src/harden/sandboxes/handoff/changes";
import type { HardenHandoffs } from "../src/harden/sandboxes/handoff/handoff";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";

/**
 * The final review of the cloud sandboxes, I-E (probe P-W1) and minor 14: a handoff's `wip:`
 * commit takes exactly the paths the person confirmed. Every uncommitted path is listed (untracked
 * ones included, ignored ones never), credential-looking files are left out unless ticked one by
 * one, nothing staged before goes along, paths are literal, and a working tree that changed
 * since the listing is refused so the dialog lists again. A stopped sandbox is woken to list only
 * after the refusals, and the listing says it was. Real git in the scripted sandbox's clone; the
 * new session's start "on this computer" fails here (no home runner), after the commit and push.
 */

const MIN = 60_000;
let env: LifecycleEnv;
beforeEach(async () => {
  env = await createLifecycleEnv();
});
afterEach(() => env.close());

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
const handoffs = () => env.sandboxes.handoffs as HardenHandoffs;
const list = (id: string, to = "local") =>
  handoffs().changes(id, ListHardenHandoffChanges.parse({ to }));
const commit = (listed: HardenHandoffChanges, paths: string[], includeCredentials: string[] = []) =>
  StartHardenHandoff.parse({
    to: "local",
    uncommitted: "commit",
    fingerprint: listed.fingerprint,
    paths,
    includeCredentials,
  });
const byPath = (listed: HardenHandoffChanges) =>
  Object.fromEntries(listed.files.map((f) => [f.path, { kind: f.kind, credential: f.credential }]));
const committedFiles = (cwd: string) =>
  git(cwd, "show", "--name-only", "--format=", "HEAD").split("\n").filter(Boolean).sort();

/** A session in a scripted sandbox with a committed base: `app.txt`, an ignore rule. */
async function sandboxed() {
  const id = await env.started();
  const repo = env.server.services.sessionRepo;
  const cwd = repo.get(id).cwd;
  git(cwd, "config", "user.name", "Test");
  git(cwd, "config", "user.email", "test@example.com");
  writeFileSync(join(cwd, ".gitignore"), "ignored.secret\n");
  writeFileSync(join(cwd, "app.txt"), "v1\n");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", "base");
  const branch = repo.get(id).branch as string;
  const bare = git(cwd, "remote", "get-url", "origin");
  return { id, cwd, branch, bare, head: git(cwd, "rev-parse", "HEAD") };
}

/** P-W1's tree: an ignored file, an untracked `.env` and private key (fake values), an edit. */
function probeTree(cwd: string) {
  writeFileSync(join(cwd, "ignored.secret"), "FAKE-IGNORED\n");
  writeFileSync(join(cwd, ".env"), "API_KEY=fake-not-a-real-key\n");
  writeFileSync(join(cwd, "id_ed25519"), "-----BEGIN OPENSSH PRIVATE KEY-----\nfake\n");
  writeFileSync(join(cwd, "app.txt"), "v2\n");
}

describe("the wip: commit takes exactly the confirmed paths (P-W1)", () => {
  it("lists every path, marks credential files, and by default commits and pushes only the edit", async () => {
    const { id, cwd, branch, bare, head } = await sandboxed();
    probeTree(cwd);
    const listed = await list(id);
    expect(byPath(listed)).toEqual({
      ".env": { kind: "untracked", credential: true },
      "app.txt": { kind: "modified", credential: false },
      id_ed25519: { kind: "untracked", credential: true },
    });
    expect(listed).toMatchObject({ truncated: false, woke: false });

    // No choice made: refused, nothing committed.
    await expect(
      handoffs().start(id, StartHardenHandoff.parse({ to: "local" })),
    ).rejects.toMatchObject({ status: 409, code: "uncommitted_changes" });
    // A credential file without its own tick: refused, nothing committed.
    await expect(handoffs().start(id, commit(listed, [".env", "app.txt"]))).rejects.toMatchObject({
      status: 400,
      code: "credential_unconfirmed",
    });
    // Committing needs the confirmed listing.
    await expect(
      handoffs().start(
        id,
        StartHardenHandoff.parse({ to: "local", uncommitted: "commit", paths: ["app.txt"] }),
      ),
    ).rejects.toMatchObject({ status: 400, code: "changes_unconfirmed" });
    expect(git(cwd, "rev-parse", "HEAD")).toBe(head);

    // The dialog's default: the credential files left out.
    await expect(handoffs().start(id, commit(listed, ["app.txt"]))).rejects.toMatchObject({
      code: "handoff_start_failed",
    });
    expect(git(cwd, "log", "-1", "--format=%s")).toMatch(/^wip: /);
    expect(committedFiles(cwd)).toEqual(["app.txt"]);
    const pushed = git(bare, "ls-tree", "-r", "--name-only", `refs/heads/${branch}`).split("\n");
    expect(pushed).toContain("app.txt");
    for (const secret of [".env", "id_ed25519", "ignored.secret"]) {
      expect(pushed).not.toContain(secret);
    }
    // What was left out is still there, uncommitted, in the old workspace.
    const status = git(cwd, "status", "--porcelain", "--untracked-files=all");
    expect(status).toContain("?? .env");
    expect(status).toContain("?? id_ed25519");
  });

  it("the fixes' probe: hooks in the clone add nothing; odd names wait for their own tick", async () => {
    const { id, cwd, branch, bare } = await sandboxed();
    writeFileSync(join(cwd, "app.txt"), "v2\n");
    writeFileSync(join(cwd, ".env"), "API_KEY=fake-not-a-real-key\n");
    const odd = `notes${String.fromCharCode(0x202e)}txt.sh`;
    writeFileSync(join(cwd, odd), "odd\n");
    const hooks = join(cwd, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    // The review's probe: a post-commit hook that amends the unticked `.env` into the commit.
    writeFileSync(
      join(hooks, "post-commit"),
      "#!/bin/sh\ngit add .env && git commit -q --amend --no-edit --no-verify\n",
      { mode: 0o755 },
    );
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const listed = await list(id);
    const oddFile = listed.files.find((f) => f.path === odd);
    expect(oddFile).toMatchObject({ oddName: true, credential: false });
    await expect(handoffs().start(id, commit(listed, ["app.txt", odd]))).rejects.toMatchObject({
      code: "credential_unconfirmed",
    });
    await expect(handoffs().start(id, commit(listed, ["app.txt"]))).rejects.toMatchObject({
      code: "handoff_start_failed",
    });
    expect(committedFiles(cwd)).toEqual(["app.txt"]);
    const pushed = git(bare, "ls-tree", "-r", "--name-only", `refs/heads/${branch}`).split("\n");
    expect(pushed).not.toContain(".env");
    expect(git(cwd, "status", "--porcelain", "--untracked-files=all")).toContain("?? .env");
  });

  it("a ticked credential file goes in; the others stay out", async () => {
    const { id, cwd } = await sandboxed();
    probeTree(cwd);
    const listed = await list(id);
    await expect(
      handoffs().start(id, commit(listed, [".env", "app.txt"], [".env"])),
    ).rejects.toMatchObject({ code: "handoff_start_failed" });
    expect(committedFiles(cwd)).toEqual([".env", "app.txt"]);
    expect(git(cwd, "status", "--porcelain", "--untracked-files=all")).toContain("?? id_ed25519");
  });

  it("nothing staged before goes along, paths are literal, and a rename takes its old path", async () => {
    const { id, cwd } = await sandboxed();
    writeFileSync(join(cwd, ".env"), "API_KEY=fake\n");
    git(cwd, "add", ".env");
    writeFileSync(join(cwd, "x*"), "a literal star\n");
    writeFileSync(join(cwd, "xy.txt"), "not ticked\n");
    git(cwd, "mv", "README.md", "READ.md");
    const listed = await list(id);
    expect(byPath(listed)).toMatchObject({
      ".env": { kind: "added", credential: true },
      "READ.md": { kind: "renamed", credential: false },
      "x*": { kind: "untracked" },
      "xy.txt": { kind: "untracked" },
    });
    expect(listed.files.find((f) => f.path === "READ.md")?.from).toBe("README.md");
    await expect(handoffs().start(id, commit(listed, ["x*", "READ.md"]))).rejects.toMatchObject({
      code: "handoff_start_failed",
    });
    // The rename is whole in the commit: the new name in its tree, the old one gone from it.
    expect(committedFiles(cwd)).toEqual(["READ.md", "x*"]);
    const tree = git(cwd, "ls-tree", "--name-only", "HEAD").split("\n");
    expect(tree).toContain("READ.md");
    expect(tree).not.toContain("README.md");
    expect(tree).not.toContain("xy.txt");
    expect(tree).not.toContain(".env");
    const status = git(cwd, "status", "--porcelain", "--untracked-files=all");
    expect(status).toContain("A  .env");
    expect(status).toContain("?? xy.txt");
  });

  it("a tree that changed since the listing is refused, and listed again shows the change", async () => {
    const { id, cwd, head } = await sandboxed();
    writeFileSync(join(cwd, "app.txt"), "v2\n");
    const listed = await list(id);
    // Same path, same status, new content: the fingerprint sees it.
    writeFileSync(join(cwd, "app.txt"), "v3, written after the listing\n");
    await expect(handoffs().start(id, commit(listed, ["app.txt"]))).rejects.toMatchObject({
      status: 409,
      code: "changes_changed",
    });
    expect(git(cwd, "rev-parse", "HEAD")).toBe(head);
    const again = await list(id);
    expect(again.fingerprint).not.toBe(listed.fingerprint);
    // A listing that was empty and isn't any more is refused too.
    git(cwd, "checkout", "--", "app.txt");
    const empty = await list(id);
    expect(empty.files).toEqual([]);
    writeFileSync(join(cwd, "late.txt"), "late\n");
    await expect(
      handoffs().start(
        id,
        StartHardenHandoff.parse({ to: "local", fingerprint: empty.fingerprint }),
      ),
    ).rejects.toMatchObject({ status: 409, code: "changes_changed" });
    expect(git(cwd, "rev-parse", "HEAD")).toBe(head);
  });

  it("the credential mark is the app's secret-file list, with any id_* key", () => {
    for (const path of [
      ".env",
      ".env.local",
      "config/.env.production",
      "id_rsa",
      "id_ed25519_sk",
    ]) {
      expect(hardenLooksLikeCredential(path), path).toBe(true);
    }
    for (const path of ["server.pem", "keys/tls.key", "cert.p12", "credentials.json", ".npmrc"]) {
      expect(hardenLooksLikeCredential(path), path).toBe(true);
    }
    for (const path of [".env.example", "id_ed25519.pub", "src/env.ts", "README.md", "ids.txt"]) {
      expect(hardenLooksLikeCredential(path), path).toBe(false);
    }
  });
});

describe("a stopped sandbox is woken only to list, and says so (minor 14)", () => {
  it("the options say it is stopped; a refused target wakes nothing; the listing says it woke", async () => {
    const { id, cwd } = await sandboxed();
    writeFileSync(join(cwd, "draft.txt"), "work in progress\n");
    await env.lifecycle.tick();
    env.advance(16 * MIN);
    await env.lifecycle.tick();
    expect(env.lifecycle.stoppedReason(id)).not.toBeNull();
    const options = await handoffs().options(id);
    expect(options.from).toMatchObject({ backend: "fake-sandbox", stopped: true });

    // A target the start would refuse: refused before any wake.
    await expect(list(id, "fake-sandbox")).rejects.toMatchObject({ code: "same_place" });
    // Docker isn't there in this env: its place refuses.
    await expect(list(id, "docker")).rejects.toMatchObject({ status: 409 });
    expect(env.lifecycle.stoppedReason(id)).not.toBeNull();
    expect(env.notes(id)).not.toContain("woken");

    const listed = await list(id);
    expect(listed.woke).toBe(true);
    expect(listed.files.map((f) => f.path)).toEqual(["draft.txt"]);
    expect(env.lifecycle.stoppedReason(id)).toBeNull();
    expect((await handoffs().options(id)).from?.stopped).toBe(false);
  });
});
