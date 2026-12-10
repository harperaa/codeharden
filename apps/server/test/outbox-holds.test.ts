import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isTransientRunnerError,
  isTurnRunningError,
  OutboxHolds,
} from "../src/services/sessions/outbox-holds";

function runnerError(code: string, message = "failed"): Error {
  return Object.assign(new Error(message), { code });
}

describe("OutboxHolds", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries a transient hold once after retryMs and clears it", () => {
    const onRetry = vi.fn();
    const holds = new OutboxHolds({ retryMs: 1_000, onRetry });
    holds.hold("s1", true);
    expect(holds.isHeld("s1")).toBe(true);
    vi.advanceTimersByTime(999);
    expect(onRetry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith("s1");
    expect(holds.isHeld("s1")).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("uses a 30 s retry by default", () => {
    const onRetry = vi.fn();
    const holds = new OutboxHolds({ onRetry });
    holds.hold("s1", true);
    vi.advanceTimersByTime(29_999);
    expect(onRetry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("never retries a hold without retry", () => {
    const onRetry = vi.fn();
    const holds = new OutboxHolds({ retryMs: 1_000, onRetry });
    holds.hold("s1", false);
    vi.advanceTimersByTime(60_000);
    expect(onRetry).not.toHaveBeenCalled();
    expect(holds.isHeld("s1")).toBe(true);
  });

  it("holding again replaces the earlier timer", () => {
    const onRetry = vi.fn();
    const holds = new OutboxHolds({ retryMs: 1_000, onRetry });
    holds.hold("s1", true);
    vi.advanceTimersByTime(600);
    holds.hold("s1", true);
    vi.advanceTimersByTime(600);
    expect(onRetry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(onRetry).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("a hold without retry cancels an earlier retry", () => {
    const onRetry = vi.fn();
    const holds = new OutboxHolds({ retryMs: 1_000, onRetry });
    holds.hold("s1", true);
    holds.hold("s1", false);
    vi.advanceTimersByTime(10_000);
    expect(onRetry).not.toHaveBeenCalled();
    expect(holds.isHeld("s1")).toBe(true);
  });

  it("release before the timer fires cancels the retry", () => {
    const onRetry = vi.fn();
    const holds = new OutboxHolds({ retryMs: 1_000, onRetry });
    holds.hold("s1", true);
    holds.release("s1");
    expect(holds.isHeld("s1")).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("releaseAll(which) releases only the picked sessions", () => {
    const onRetry = vi.fn();
    const holds = new OutboxHolds({ retryMs: 1_000, onRetry });
    holds.hold("a1", true);
    holds.hold("a2", false);
    holds.hold("b1", true);
    holds.releaseAll((id) => id.startsWith("a"));
    expect(holds.isHeld("a1")).toBe(false);
    expect(holds.isHeld("a2")).toBe(false);
    expect(holds.isHeld("b1")).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith("b1");
  });

  it("releaseAll() releases every hold", () => {
    const onRetry = vi.fn();
    const holds = new OutboxHolds({ retryMs: 1_000, onRetry });
    holds.hold("a", true);
    holds.hold("b", false);
    holds.releaseAll();
    expect(holds.isHeld("a")).toBe(false);
    expect(holds.isHeld("b")).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(onRetry).not.toHaveBeenCalled();
  });
});

describe("isTurnRunningError", () => {
  it("is true for turn_running", () => {
    expect(isTurnRunningError(runnerError("turn_running"))).toBe(true);
  });

  it("is true for command_failed with the provider's words, in any case", () => {
    expect(isTurnRunningError(runnerError("command_failed", "A turn is already running"))).toBe(
      true,
    );
    expect(isTurnRunningError(runnerError("command_failed", "TURN IS ALREADY RUNNING"))).toBe(true);
  });

  it("is false for command_failed with other text, other codes and non-errors", () => {
    expect(isTurnRunningError(runnerError("command_failed", "bad input"))).toBe(false);
    expect(isTurnRunningError(runnerError("timeout", "turn is already running"))).toBe(false);
    expect(isTurnRunningError({ code: "command_failed", message: "turn is already running" })).toBe(
      false,
    );
    expect(isTurnRunningError(new Error("turn is already running"))).toBe(false);
    expect(isTurnRunningError(undefined)).toBe(false);
  });
});

describe("isTransientRunnerError", () => {
  it("is true for runner_unavailable and timeout", () => {
    expect(isTransientRunnerError(runnerError("runner_unavailable"))).toBe(true);
    expect(isTransientRunnerError(runnerError("timeout"))).toBe(true);
  });

  it("is false for other codes and errors without one", () => {
    expect(isTransientRunnerError(runnerError("command_failed"))).toBe(false);
    expect(isTransientRunnerError(runnerError("turn_running"))).toBe(false);
    expect(isTransientRunnerError(new Error("timeout"))).toBe(false);
    expect(isTransientRunnerError(null)).toBe(false);
  });
});
