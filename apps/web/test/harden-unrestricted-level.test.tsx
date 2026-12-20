import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AutonomyPicker } from "@/components/composer/pickers";
import {
  HARDEN_UNRESTRICTED_LEVEL,
  hardenOfferedLevels,
} from "@/components/harden/permission-levels";
import { AUTONOMY, AUTONOMY_LEVELS } from "@/components/thread/autonomy";

/**
 * CodeHarden does not offer the Unrestricted permission level (`docs/harden/UPSTREAM-DEVIATIONS.md`):
 * no level picker lists it. Every picker lists `AUTONOMY_LEVELS`, so the Permissions menu stands
 * for them all.
 *
 * The same file runs before and after the sync that brings the level (upstream 0.13.4, #696),
 * whose marker is upstream's confirmation dialog for it.
 */

const LEVEL_ARRIVED = existsSync(
  resolve(import.meta.dirname, "../src/components/thread/unrestricted-confirm.tsx"),
);

describe("the levels CodeHarden offers", () => {
  it("leaves Unrestricted out and keeps the others in order", () => {
    expect(hardenOfferedLevels(["read_only", "unrestricted", "auto", "full"])).toEqual([
      "read_only",
      "auto",
      "full",
    ]);
    expect(AUTONOMY_LEVELS).toEqual(["read_only", "supervised", "auto", "full"]);
    expect(AUTONOMY_LEVELS).not.toContain(HARDEN_UNRESTRICTED_LEVEL);
  });

  it("never lists Unrestricted in the Permissions menu", async () => {
    const onChange = vi.fn();
    render(<AutonomyPicker value="full" onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Permissions" }), { key: "Enter" });
    const menu = await screen.findByTestId("permissions-menu");
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((i) => i.textContent);
    expect(items).toHaveLength(4);
    expect(items.join(" ")).toMatch(/Full/);
    expect(items.join(" ")).not.toMatch(/Unrestricted/);
  });

  it.runIf(LEVEL_ARRIVED)("leaves it out although upstream's labels name it", () => {
    expect(Object.keys(AUTONOMY)).toContain(HARDEN_UNRESTRICTED_LEVEL);
    expect(AUTONOMY_LEVELS).not.toContain(HARDEN_UNRESTRICTED_LEVEL);
  });
});
