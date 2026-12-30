import { FactoryLimits } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  hasWriteAccess,
  isTrustedAuthor,
  mayAutoMerge,
  trustedLogins,
} from "../src/services/factory/trust";
import { authorAssociation } from "../src/services/github/graphql";

describe("trusted authors (§10.1)", () => {
  const limits = FactoryLimits.parse({ trustedAuthors: ["Alice", "@bob"] });

  it("trusts the listed logins and the GitHub account, case-insensitively, and nobody else", () => {
    const trusted = trustedLogins(limits, "Owner");
    expect(isTrustedAuthor("alice", trusted)).toBe(true);
    expect(isTrustedAuthor("BOB", trusted)).toBe(true);
    expect(isTrustedAuthor("owner", trusted)).toBe(true);
    expect(isTrustedAuthor("mallory", trusted)).toBe(false);
    expect(isTrustedAuthor(null, trusted)).toBe(false);
    expect(isTrustedAuthor("owner", trustedLogins(limits, null))).toBe(false);
  });

  it("counts owners, organization members and collaborators as having write access", () => {
    for (const a of ["owner", "member", "collaborator"] as const) {
      expect(hasWriteAccess(a)).toBe(true);
    }
    for (const a of ["contributor", "first_time_contributor", "none", null, undefined] as const) {
      expect(hasWriteAccess(a)).toBe(false);
    }
    // GitHub sends upper-case values; unknown ones count as `none`.
    expect(hasWriteAccess(authorAssociation("COLLABORATOR"))).toBe(true);
    expect(hasWriteAccess(authorAssociation("SOMETHING_NEW"))).toBe(false);
  });

  it("rejects things that are not GitHub logins", () => {
    expect(FactoryLimits.safeParse({ trustedAuthors: ["not a login"] }).success).toBe(false);
    expect(FactoryLimits.safeParse({ trustedAuthors: ["renovate[bot]"] }).success).toBe(true);
  });

  it("auto-merges only trusted work, and only with auto-merge on", () => {
    expect(mayAutoMerge({ trust: "trusted" }, { autoMerge: true })).toBe(true);
    expect(mayAutoMerge({ trust: "admitted" }, { autoMerge: true })).toBe(false);
    expect(mayAutoMerge({ trust: "untrusted" }, { autoMerge: true })).toBe(false);
    expect(mayAutoMerge({ trust: "trusted" }, { autoMerge: false })).toBe(false);
    expect(FactoryLimits.parse({}).autoMerge).toBe(false);
  });
});
