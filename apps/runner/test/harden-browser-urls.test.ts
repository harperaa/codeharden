import { describe, expect, it } from "vitest";
import { normalizeUrl } from "../src/browser/urls";

/**
 * Agents use the session browser without approvals, so a page from disk would let one read what
 * the permission rules guard. Every navigation the runner makes goes through `normalizeUrl`.
 */
describe("addresses the runner's browser opens", () => {
  it("refuses files on disk, however they are written, and says to serve them", () => {
    for (const input of [
      "file:///etc/passwd",
      " FILE:///C:/Users/me/.ssh/id_ed25519",
      "file://server/share/x",
      "file:/etc/passwd",
      "view-source:file:///etc/passwd",
      "C:\\Users\\me\\.env",
      "c:/Users/me/.env",
      "\\\\server\\share\\x",
      "/etc/passwd",
      "~/.ssh/id_ed25519",
      "../secrets.html",
    ]) {
      expect(() => normalizeUrl(input), input).toThrow(/Serve the folder over HTTP/);
    }
  });

  it("refuses the browser's own pages and scripts", () => {
    for (const input of [
      "chrome://settings",
      "edge://downloads-hub",
      "devtools://devtools/x",
      "javascript:alert(1)",
      "view-source:http://localhost/",
      "about:config",
    ]) {
      expect(() => normalizeUrl(input), input).toThrow(/not allowed/);
    }
  });

  it("opens web addresses, with http:// for a bare host", () => {
    expect(normalizeUrl("localhost:5173/app")).toBe("http://localhost:5173/app");
    expect(normalizeUrl("example.com")).toBe("http://example.com/");
    expect(normalizeUrl("https://example.com/?next=file:///x")).toBe(
      "https://example.com/?next=file:///x",
    );
    expect(normalizeUrl("about:blank")).toBe("about:blank");
    expect(normalizeUrl("data:text/html,hi")).toBe("data:text/html,hi");
  });
});
