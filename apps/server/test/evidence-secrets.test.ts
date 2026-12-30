import { readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { INVALID_COPY_SUFFIX } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shareToChat } from "../src/mcp/tools/share-to-chat";
import { RemoteAccessStore } from "../src/network/store";
import type { AppServices } from "../src/services/container";
import { EVIDENCE_BRANCH } from "../src/services/github/evidence";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

// #167: evidence is published to GitHub (public on a public repo, and kept in history), and
// shared files become artifacts evidence can publish by id, so secrets files and CodeDen's own
// credentials never go out, by any name or alias.

/**
 * File symlinks need a privilege on Windows (Developer Mode), so tests also model one without
 * it: a `link` is an ordinary file whose real path (`realPathOf`) is its `target`, which is
 * what the evidence and share checks see of a real file symlink.
 */
const links = vi.hoisted(() => new Map<string, string>());
vi.mock("../src/services/files/path-guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/services/files/path-guard")>();
  return {
    ...actual,
    realPathOf: (path: string) => actual.realPathOf(links.get(resolve(path)) ?? path),
  };
});

let env: GithubEnv;
const P = "p-gh";
const SECRET = "SECRET=hunter2\n";
const refused = { status: 403, code: "secret_file" };
/** Refused as a secret, or before that because its real file is outside the artifacts folder. */
const refusedOrOutside = {
  status: 403,
  code: expect.stringMatching(/^(secret_file|path_outside_root)$/),
};

beforeEach(() => {
  env = createGithubEnv();
});
afterEach(async () => {
  links.clear();
  await env.close();
});

/** A stand-in file symlink at `path` to `target`, which needs no privilege (see `links`). */
function stubFileSymlink(target: string, path: string) {
  writeFileSync(path, "a harmless decoy\n");
  links.set(resolve(path), target);
}

/** A session linked to issue #1, the default evidence target. */
function issueSession() {
  env.gh.addIssue();
  return env.addSession({ issue: { number: 1, url: "https://github.com/acme/widgets/issues/1" } });
}

function nothingPublished() {
  expect(env.gh.gitData.refs.get(`refs/heads/${EVIDENCE_BRANCH}`)).toBeUndefined();
  expect(env.gh.issues.get(1)?.comments ?? []).toHaveLength(0);
}

function saveArtifact(sessionId: string, name: string, bytes = Buffer.from(SECRET)) {
  return env.artifacts.save({
    bytes,
    name,
    mediaType: name.endsWith(".png") ? "image/png" : "text/plain",
    kind: "file",
    projectId: P,
    sessionId,
  });
}

/** `share_to_chat`'s handler, with the services it reads before storing anything. */
function share(sessionId: string, input: { path: string; name?: string }) {
  const services = {
    sessionRepo: env.repo,
    artifacts: env.artifacts,
    paths: { home: env.dir },
  } as unknown as AppServices;
  return shareToChat.handler(input, { services, sessionId } as never);
}

/** A file symlink, or skip: Windows without Developer Mode can't create one. */
function fileSymlinkOrSkip(target: string, path: string, skip: () => void) {
  try {
    symlinkSync(target, path, "file");
  } catch {
    skip();
  }
}

/** Each symlink test runs with a real file symlink where allowed, and always with a stand-in. */
const LINKS: Array<[string, (target: string, path: string, skip: () => void) => void]> = [
  ["a real file symlink", fileSymlinkOrSkip],
  ["a stand-in file symlink", (target, path) => stubFileSymlink(target, path)],
];

describe("attach_evidence refuses secrets", () => {
  it("refuses a secret under a harmless name, and a harmless file under a secret's name", async () => {
    writeFileSync(join(env.dir, ".env"), SECRET);
    writeFileSync(join(env.dir, "notes.txt"), "notes\n");
    const session = issueSession();
    const attach = (file: { path: string; name: string }) =>
      env.service.attachEvidence(session.id, { files: [file] });
    await expect(attach({ path: ".env", name: "config.txt" })).rejects.toMatchObject(refused);
    await expect(attach({ path: "notes.txt", name: ".env" })).rejects.toMatchObject(refused);
    nothingPublished();
  });

  it("refuses an artifact saved under a secret's name, by id and by its file path", async () => {
    const session = issueSession();
    const artifact = saveArtifact(session.id, ".env");
    await expect(
      env.service.attachEvidence(session.id, {
        files: [{ artifactId: artifact.id, name: "log.txt" }],
      }),
    ).rejects.toMatchObject(refused);
    await expect(
      env.service.attachEvidence(session.id, {
        files: [{ path: env.artifacts.filePath(artifact), name: "report.txt" }],
      }),
    ).rejects.toMatchObject(refused);
    nothingPublished();
  });

  for (const [kind, link] of LINKS) {
    it(`refuses an artifact whose file is ${kind} to a secret`, async (ctx) => {
      const session = issueSession();
      const artifact = saveArtifact(session.id, "shot.png", Buffer.from([0x89, 0x50]));
      const file = env.artifacts.filePath(artifact);
      writeFileSync(join(dirname(file), ".env"), SECRET);
      unlinkSync(file);
      link(join(dirname(file), ".env"), file, () => ctx.skip());
      await expect(
        env.service.attachEvidence(session.id, { files: [{ artifactId: artifact.id }] }),
      ).rejects.toMatchObject(refused);
      nothingPublished();
    });

    it(`refuses ${kind} to a secret`, async (ctx) => {
      writeFileSync(join(env.dir, ".env"), SECRET);
      link(join(env.dir, ".env"), join(env.dir, "report.txt"), () => ctx.skip());
      const session = issueSession();
      await expect(
        env.service.attachEvidence(session.id, { files: [{ path: "report.txt" }] }),
      ).rejects.toMatchObject(refused);
      nothingPublished();
    });
  }

  it("still attaches .env.example, screenshots and oddly named ordinary files", async () => {
    writeFileSync(join(env.dir, ".env.example"), "SECRET=\n");
    writeFileSync(join(env.dir, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(env.dir, "-results (1).log"), "ok\n");
    const session = issueSession();
    const result = await env.service.attachEvidence(session.id, {
      files: [{ path: ".env.example" }, { path: "shot.png" }, { path: "-results (1).log" }],
    });
    expect(result.files.map((f) => f.name)).toEqual(["env.example", "shot.png", "results-1.log"]);
  });
});

describe("copies CodeDen keeps of a damaged credential file", () => {
  // #170: a malformed remote-access.json is kept as `remote-access.json.invalid-<timestamp>`,
  // with the password and session-token hashes still in it.
  function remoteAccessBackup(): string {
    const file = join(env.dir, "remote-access.json");
    writeFileSync(file, '{"enabled":true,"password":{"hash":"scrypt$secret-hash"');
    let copy: string | undefined;
    new RemoteAccessStore(
      file,
      () => 1_700_000_000_000,
      (reset) => {
        copy = reset.copy;
      },
    );
    expect(copy).toBe(`${file}${INVALID_COPY_SUFFIX}1700000000000`);
    expect(readFileSync(copy as string, "utf8")).toContain("secret-hash");
    return copy as string;
  }

  function nothingStored(sessionId: string) {
    expect(env.artifacts.list({ sessionId })).toEqual([]);
    nothingPublished();
  }

  it("attach_evidence refuses the remote-access backup, under any published name", async () => {
    const copy = remoteAccessBackup();
    const session = issueSession();
    for (const file of [{ path: copy }, { path: copy, name: "notes.txt" }]) {
      await expect(env.service.attachEvidence(session.id, { files: [file] })).rejects.toMatchObject(
        refused,
      );
    }
    nothingStored(session.id);
  });

  for (const [kind, link] of LINKS) {
    it(`refuses the backup through ${kind} with a harmless name`, async (ctx) => {
      const copy = remoteAccessBackup();
      link(copy, join(env.dir, "report.txt"), () => ctx.skip());
      const session = issueSession();
      await expect(
        env.service.attachEvidence(session.id, { files: [{ path: "report.txt" }] }),
      ).rejects.toMatchObject(refused);
      await expect(share(session.id, { path: "report.txt" })).rejects.toMatchObject(refused);
      nothingStored(session.id);
    });

    it(`refuses an artifact whose file is ${kind} to the backup, attached by id`, async (ctx) => {
      const copy = remoteAccessBackup();
      const session = issueSession();
      const artifact = saveArtifact(session.id, "shot.png", Buffer.from([0x89, 0x50]));
      const file = env.artifacts.filePath(artifact);
      unlinkSync(file);
      link(copy, file, () => ctx.skip());
      // The backup sits next to remote-access.json, outside the artifacts folder, so a real link
      // to it may be refused by the artifacts folder's own check first (`path_outside_root`). The
      // stand-in passes that check, so it must be the secrets check that refuses it.
      await expect(
        env.service.attachEvidence(session.id, {
          files: [{ artifactId: artifact.id, name: "shot.png" }],
        }),
      ).rejects.toMatchObject(link === fileSymlinkOrSkip ? refusedOrOutside : refused);
      nothingPublished();
    });
  }
});
