import type { HardenPublicLinkRecord } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  expiresAt,
  type LinkedPreview,
  linkedPort,
  linkInfo,
  linkOrigin,
} from "../src/harden/sandboxes/public-link-parts";

/**
 * The server's own pieces of a public link (`public-link-parts.ts`): which origin a driver may
 * hand out, which port of the preview is linked, and a link as it is shown (never its URL).
 */

describe("linkOrigin", () => {
  it("returns only the origin of an https URL, without its path, query or fragment", () => {
    expect(linkOrigin("https://abc-3000.sandbox.example.dev/some/path?x=1#y")).toBe(
      "https://abc-3000.sandbox.example.dev",
    );
    expect(linkOrigin("https://gate.example.dev:8443/")).toBe("https://gate.example.dev:8443");
  });

  it("allows plain http on this machine's loopback only", () => {
    expect(linkOrigin("http://127.0.0.1:41234/x")).toBe("http://127.0.0.1:41234");
    for (const url of [
      "http://localhost:41234",
      "http://gate.example.dev",
      "http://10.0.0.5:3000",
      "http://[::1]:3000",
      "http://127.0.0.2:3000",
    ]) {
      expect(linkOrigin(url), url).toBeNull();
    }
  });

  it("refuses a URL that carries a user name or a password", () => {
    expect(linkOrigin("https://user@gate.example.dev/")).toBeNull();
    expect(linkOrigin("https://user:pw@gate.example.dev/")).toBeNull();
    expect(linkOrigin("https://:pw@gate.example.dev/")).toBeNull();
    expect(linkOrigin("http://me@127.0.0.1:3000/")).toBeNull();
  });

  it("refuses garbage and other schemes", () => {
    for (const url of [
      "",
      "not a url",
      "gate.example.dev",
      "//gate.example.dev",
      "ftp://gate.example.dev",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "ws://127.0.0.1:3000",
    ]) {
      expect(linkOrigin(url), url).toBeNull();
    }
  });
});

describe("linkedPort", () => {
  const preview = (url: string | null, ports = [3000, 5173]): LinkedPreview => ({
    runId: "run-1",
    status: "running",
    url,
    ports,
  });

  it("is the preview URL's port when the run was given it", () => {
    expect(linkedPort(preview("http://127.0.0.1:5173/"))).toBe(5173);
    expect(linkedPort(preview("http://127.0.0.1:3000/app"))).toBe(3000);
  });

  it("is null for a port that isn't one of the run's", () => {
    expect(linkedPort(preview("http://127.0.0.1:4000/"))).toBeNull();
    expect(linkedPort(preview("http://127.0.0.1:3000/", []))).toBeNull();
  });

  it("is null for a URL with no port, even when the run has port 0 or 80", () => {
    expect(linkedPort(preview("http://127.0.0.1/", [0, 80]))).toBeNull();
    expect(linkedPort(preview("https://example.dev/", [0, 443]))).toBeNull();
  });

  it("is null with no URL, or one that can't be read", () => {
    expect(linkedPort(preview(null))).toBeNull();
    expect(linkedPort(preview("not a url", [0]))).toBeNull();
    expect(linkedPort(preview("", [0]))).toBeNull();
  });
});

describe("a link's lifetime and how it is shown", () => {
  const record: HardenPublicLinkRecord = {
    sessionId: "ses-1",
    projectId: "prj-1",
    backend: "fake-sandbox",
    createdAt: "2026-12-03T10:00:00.000Z",
    sandbox: "sbx-1",
    gatePort: 8787,
  } as HardenPublicLinkRecord;

  it("ends after the backend's link minutes", () => {
    const created = Date.parse(record.createdAt);
    expect(expiresAt(record.createdAt, { publicLinkMinutes: 30 })).toBe(created + 30 * 60_000);
    expect(expiresAt(record.createdAt, { publicLinkMinutes: 1 })).toBe(created + 60_000);
    expect(expiresAt(record.createdAt, { publicLinkMinutes: 24 * 60 })).toBe(
      created + 24 * 3_600_000,
    );
  });

  it("shows when it ends, by the same minutes", () => {
    expect(linkInfo(record, { publicLinkMinutes: 45 })).toEqual({
      sessionId: "ses-1",
      projectId: "prj-1",
      backend: "fake-sandbox",
      createdAt: "2026-12-03T10:00:00.000Z",
      expiresAt: "2026-12-03T10:45:00.000Z",
    });
  });

  it("never carries a URL, the sandbox, the gate's port or anything else of the record", () => {
    const withMore = {
      ...record,
      url: "https://abc.example.dev/?token=secret",
      token: "secret",
    } as HardenPublicLinkRecord;
    const info = linkInfo(withMore, { publicLinkMinutes: 10 });
    expect(Object.keys(info).sort()).toEqual([
      "backend",
      "createdAt",
      "expiresAt",
      "projectId",
      "sessionId",
    ]);
    expect(JSON.stringify(info)).not.toMatch(/https?:|secret|sbx-1|8787/);
  });
});
