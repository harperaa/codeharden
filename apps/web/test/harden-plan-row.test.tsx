import {
  type CloudAccountPlan,
  type CloudBackendSettings,
  defaultCloudBackendSettings,
} from "@codeden/contracts";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PlanRow, planHelp, planValueText } from "@/components/harden/sandboxes/plan-row";

/**
 * The plan on a backend's card: read from the provider, or "couldn't be read" with a choice to
 * state it, which is then "stated by you"; a read plan that differs from the stated one says so.
 */

const OPTIONS = [
  { id: "hobby", label: "Hobby" },
  { id: "pro", label: "Pro" },
  { id: "enterprise", label: "Enterprise" },
];
const EFFECT = "Sets how data transfer is priced and the longest run.";
const UNREAD: CloudAccountPlan = {
  options: OPTIONS,
  read: null,
  readFailure: "Vercel refused to show the team's details to this token (403, 403).",
  stated: null,
  effective: null,
  source: "unknown",
  effect: EFFECT,
};

function renderRow(
  plan: CloudAccountPlan,
  settings: Partial<CloudBackendSettings> = {},
  remote = false,
) {
  const onChange = vi.fn();
  render(
    <PlanRow
      plan={plan}
      settings={{ ...defaultCloudBackendSettings(true), ...settings }}
      remote={remote}
      onChange={onChange}
    />,
  );
  return onChange;
}

describe("the plan row", () => {
  it("couldn't be read: says so and why, and offers to state it", () => {
    const onChange = renderRow(UNREAD);
    expect(screen.getByTestId("sandbox-plan-value").textContent).toBe("Couldn't be read");
    expect(screen.getByTestId("sandbox-plan-help").textContent).toContain("refused");
    expect(screen.getByTestId("sandbox-plan-help").textContent).toContain(EFFECT);
    fireEvent.change(screen.getByTestId("sandbox-plan-stated"), { target: { value: "pro" } });
    expect(onChange).toHaveBeenCalledWith({ statedPlan: "pro" });
  });

  it("stated: labelled 'stated by you', and can be cleared", () => {
    const plan = { ...UNREAD, stated: "pro", effective: "pro", source: "stated" as const };
    const onChange = renderRow(plan, { statedPlan: "pro" });
    expect(screen.getByTestId("sandbox-plan-value").textContent).toBe("Pro (stated by you)");
    expect(planHelp(plan, false)).toContain("Using Pro, stated by you, until it can be read.");
    fireEvent.change(screen.getByTestId("sandbox-plan-stated"), { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith({ statedPlan: null });
  });

  it("read: no choice, and a differing stated plan is named as not used", () => {
    const plan: CloudAccountPlan = {
      ...UNREAD,
      read: "pro",
      readFailure: null,
      stated: "hobby",
      effective: "pro",
      source: "read",
    };
    renderRow(plan, { statedPlan: "hobby" });
    expect(screen.getByTestId("sandbox-plan-value").textContent).toBe("Pro");
    expect(screen.queryByTestId("sandbox-plan-stated")).toBeNull();
    expect(screen.getByTestId("sandbox-plan-help").textContent).toContain(
      "You stated Hobby; the plan read from the provider is used.",
    );
  });

  it("from another device a plan can only be cleared", () => {
    renderRow(UNREAD, {}, true);
    const select = screen.getByTestId("sandbox-plan-stated") as HTMLSelectElement;
    const pro = [...select.options].find((o) => o.value === "pro");
    expect(pro?.disabled).toBe(true);
    expect(planHelp(UNREAD, true)).toContain("done on the computer running the app");
  });

  it("nothing for a backend whose plan doesn't matter", () => {
    const { container } = render(
      <PlanRow
        plan={null}
        settings={defaultCloudBackendSettings(true)}
        remote={false}
        onChange={vi.fn()}
      />,
    );
    expect(container.textContent).toBe("");
    expect(planValueText(UNREAD)).toBe("Couldn't be read");
  });
});
