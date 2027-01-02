import type { SecureFoundationPhase } from "@codeden/contracts";
import { useEffect, useState } from "react";

/** Per-project collapse and dismiss of the Secure Foundation setup card, in this browser. */
export const SECURE_FOUNDATION_CARD_STORAGE_KEY = "codeharden.secure-foundation-card.v1";

/** Projects remembered; the least recently written go first. */
const MAX_PROJECTS = 100;

/** What this browser keeps for one project's setup card. */
export interface SecureFoundationCardMemory {
  collapsed: boolean;
  dismissed: boolean;
  /** Setup session id when last dismissed; null when none was in the snapshot. */
  sessionId: string | null;
  /** Phase when last dismissed; null when there was no session. */
  phase: SecureFoundationPhase | null;
}

const DEFAULT: SecureFoundationCardMemory = {
  collapsed: false,
  dismissed: false,
  sessionId: null,
  phase: null,
};

type Store = Record<string, SecureFoundationCardMemory>;

/** What this page dismissed, for when localStorage can't be written (private mode, quota). */
let memory: Store = {};
let storageWorks = true;

const PHASES = new Set<string>([
  "cloning",
  "preparing",
  "installing",
  "waiting",
  "running",
  "stopped",
  "failed",
]);

function parseMemory(value: unknown): SecureFoundationCardMemory | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const phase = row.phase;
  return {
    collapsed: row.collapsed === true,
    dismissed: row.dismissed === true,
    sessionId: typeof row.sessionId === "string" ? row.sessionId : null,
    phase: typeof phase === "string" && PHASES.has(phase) ? (phase as SecureFoundationPhase) : null,
  };
}

function parse(raw: string | null): Store {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Store = {};
    for (const [id, entry] of Object.entries(value)) {
      const parsed = parseMemory(entry);
      if (parsed) out[id] = parsed;
    }
    return out;
  } catch {
    return {};
  }
}

function loadAll(): Store {
  if (!storageWorks) return memory;
  try {
    return parse(localStorage.getItem(SECURE_FOUNDATION_CARD_STORAGE_KEY));
  } catch {
    return memory;
  }
}

function saveAll(next: Store): void {
  memory = next;
  try {
    localStorage.setItem(SECURE_FOUNDATION_CARD_STORAGE_KEY, JSON.stringify(next));
    storageWorks = true;
  } catch {
    storageWorks = false;
  }
}

/** The remembered view of `projectId`'s setup card; expanded and shown when nothing is stored. */
export function readSecureFoundationCard(projectId: string): SecureFoundationCardMemory {
  return loadAll()[projectId] ?? DEFAULT;
}

/** Remember collapse and dismiss for `projectId`. */
export function writeSecureFoundationCard(
  projectId: string,
  next: SecureFoundationCardMemory,
): void {
  const saved = { ...loadAll() };
  delete saved[projectId];
  saved[projectId] = next;
  const ids = Object.keys(saved);
  for (const old of ids.slice(0, Math.max(0, ids.length - MAX_PROJECTS))) delete saved[old];
  saveAll(saved);
}

/**
 * Whether a dismissed card should come back: the setup failed after it was dismissed, or a
 * setup session is showing that is not the one recorded at dismiss (a new session, including
 * one that starts after the previous session had left the snapshot).
 */
export function shouldReshowSecureFoundationCard(
  stored: SecureFoundationCardMemory,
  sessionId: string | null,
  phase: SecureFoundationPhase | null,
): boolean {
  if (!stored.dismissed) return false;
  if (phase === "failed" && stored.phase !== "failed") return true;
  return sessionId !== null && sessionId !== stored.sessionId;
}

export interface SecureFoundationCardView {
  collapsed: boolean;
  dismissed: boolean;
  collapse: () => void;
  expand: () => void;
  dismiss: () => void;
  restore: () => void;
}

/**
 * Collapse and dismiss for this project's setup card. `ready` is true once the snapshot is
 * in, so a loading page is not read as "no session". A fail or a new setup session clears
 * dismiss and expands the card.
 */
export function useSecureFoundationCardView(
  projectId: string,
  sessionId: string | null,
  phase: SecureFoundationPhase | null,
  ready: boolean,
): SecureFoundationCardView {
  const [view, setView] = useState(() => readSecureFoundationCard(projectId));

  useEffect(() => {
    setView(readSecureFoundationCard(projectId));
  }, [projectId]);

  useEffect(() => {
    if (!ready) return;
    const stored = readSecureFoundationCard(projectId);
    if (!shouldReshowSecureFoundationCard(stored, sessionId, phase)) return;
    const next: SecureFoundationCardMemory = {
      collapsed: false,
      dismissed: false,
      sessionId,
      phase,
    };
    writeSecureFoundationCard(projectId, next);
    setView(next);
  }, [ready, projectId, sessionId, phase]);

  const persist = (next: SecureFoundationCardMemory) => {
    writeSecureFoundationCard(projectId, next);
    setView(next);
  };

  return {
    collapsed: view.collapsed,
    dismissed: view.dismissed,
    collapse: () => persist({ ...view, collapsed: true }),
    expand: () => persist({ ...view, collapsed: false }),
    dismiss: () =>
      persist({
        collapsed: view.collapsed,
        dismissed: true,
        sessionId,
        phase,
      }),
    restore: () =>
      persist({
        collapsed: false,
        dismissed: false,
        sessionId: view.sessionId,
        phase: view.phase,
      }),
  };
}
