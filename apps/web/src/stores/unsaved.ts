import { useMemo } from "react";
import { create } from "zustand";

/** What was typed, and the saved version it was started from (as `print` writes it). */
interface Draft {
  value: unknown;
  base: string;
}

const STORAGE_KEY = "codeden.unsaved";

/** What this tab still held when it was last left or reloaded. */
function kept(): Record<string, Draft> {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

const useDrafts = create<{ drafts: Record<string, Draft> }>()(() => ({ drafts: kept() }));

function keep() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(useDrafts.getState().drafts));
  } catch {
    // No room or no storage: it still survives everything but a reload.
  }
}

// Written when the tab goes away rather than on every key: a file can be long.
if (typeof window !== "undefined") window.addEventListener("pagehide", keep);

/** Where an answer to an agent's question or plan is kept until it is given. */
export const answerKey = (sessionId: string, requestId: string) =>
  `answer:${sessionId}:${requestId}`;

/**
 * Forget the answers to sessions that aren't `waiting` for one any more: it was given in another
 * tab or by the project manager, or the agent stopped.
 */
export function forgetAnswers(waiting: ReadonlySet<string>): void {
  const all = Object.entries(useDrafts.getState().drafts);
  const left = all.filter(([key]) => {
    const [kind, sessionId = ""] = key.split(":");
    return kind !== "answer" || waiting.has(sessionId);
  });
  if (left.length === all.length) return;
  useDrafts.setState({ drafts: Object.fromEntries(left) });
  keep();
}

const print = (value: unknown) => JSON.stringify(value) ?? "";

export interface Unsaved<T> {
  /** What was typed, or what is saved while nothing was. */
  value: T;
  /** It says something else than what is saved. */
  dirty: boolean;
  /** What is saved changed since this was started, so saving would replace that change. */
  outdated: boolean;
  set: (next: T | ((value: T) => T)) => void;
  /** Forget what was typed: it was sent, or isn't wanted. */
  drop: () => void;
  /** `value` was saved: forget it, but keep what was typed since. */
  settle: (value: T) => void;
}

/**
 * Text (or a form) that isn't saved yet, kept under `key` while you look at other pages and across
 * a reload of this tab. `saved` is what it starts from: the file, the settings, or an empty text.
 */
export function useUnsaved<T>(key: string, saved: T): Unsaved<T> {
  const draft = useDrafts((s) => s.drafts[key]);
  const now = useMemo(() => print(saved), [saved]);
  const value = draft ? (draft.value as T) : saved;
  // Nothing to compare with while what is saved is still loading.
  const dirty = useMemo(
    () => draft !== undefined && now !== "" && print(value) !== now,
    [draft, value, now],
  );
  const drop = () =>
    useDrafts.setState(({ drafts: { [key]: _gone, ...rest } }) => ({ drafts: rest }));
  return {
    value,
    dirty,
    outdated: dirty && draft?.base !== now,
    set: (next) => {
      const before = useDrafts.getState().drafts[key];
      const from = before ? (before.value as T) : saved;
      const to = typeof next === "function" ? (next as (value: T) => T)(from) : next;
      if (print(to) === now) return drop();
      useDrafts.setState((s) => ({
        drafts: { ...s.drafts, [key]: { value: to, base: before?.base ?? now } },
      }));
    },
    drop,
    settle: (value) => {
      const left = useDrafts.getState().drafts[key];
      if (!left || print(left.value) === print(value)) return drop();
      useDrafts.setState((s) => ({
        drafts: { ...s.drafts, [key]: { ...left, base: print(value) } },
      }));
    },
  };
}

/** Whether something unsaved is kept under `key`, for a mark in a list. */
export const useHasUnsaved = (key: string) => useDrafts((s) => s.drafts[key] !== undefined);
