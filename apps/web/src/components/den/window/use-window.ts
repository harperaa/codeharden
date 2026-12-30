import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { leftDen } from "@/lib/home-view";
import type { DenPage, LiveNeed } from "../live/needs";
import type { Rooms } from "../live/rooms";

/** Something that is decided in the window, for the question it belongs to. */
export interface OpenDecision {
  kind: "decision";
  page: Extract<DenPage, { kind: "request" | "spec" | "pull_request" }>;
  need: LiveNeed;
  engine: Rooms;
}
/** A page of CodeDen, by its path. */
export interface OpenPath {
  kind: "path";
  path: string;
}
export type Opened = (OpenDecision | OpenPath) & { id: number };

export interface DenWindowState {
  /** What is on top of what it was opened from; empty while the window is closed. */
  opened: readonly Opened[];
  openPath: (path: string) => void;
  openPage: (page: DenPage, need: LiveNeed, engine: Rooms) => void;
  back: () => void;
  close: () => void;
  /** Leaves the Den for the full app: only ever because the person asked for exactly that. */
  leaveFor: (path: string) => void;
}

const DEN = /^\/den(?=$|[/?#])/;
export const isDen = (path: string): boolean => DEN.test(path);

/**
 * What the Den opens stays in the Den (§13.1). A link in a reply, a button of a dialog, an address
 * from outside: whatever would show another page while the Den is on screen shows it in the Den's
 * window instead, because the guard stands in the router itself. The browser's own back and
 * forward still work, and `leaveFor` is the one way past it.
 */
export function useDenWindow(): DenWindowState {
  const { history } = useRouter();
  const [opened, setOpened] = useState<readonly Opened[]>([]);
  const last = useRef(0);
  const open = (next: OpenDecision | OpenPath) => {
    const id = ++last.current;
    setOpened((was) => [...was, { ...next, id }]);
  };
  const openPath = (path: string) => {
    if (isDen(path)) setOpened([]);
    else open({ kind: "path", path });
  };
  const caught = useEffectEvent(openPath);
  useEffect(
    () =>
      history.block({
        enableBeforeUnload: false,
        blockerFn: ({ action, nextLocation }) => {
          const isLeaving = action === "PUSH" || action === "REPLACE";
          if (!isLeaving || isDen(nextLocation.pathname)) return false;
          caught(nextLocation.href);
          return true;
        },
      }),
    [history],
  );
  return {
    opened,
    openPath,
    openPage: (page, need, engine) => {
      if (page.kind === "session") openPath(`/sessions/${encodeURIComponent(page.sessionId)}`);
      else if (page.kind === "item")
        openPath(
          `/projects/${encodeURIComponent(page.projectId)}/factory/${encodeURIComponent(page.itemId)}`,
        );
      else open({ kind: "decision", page, need, engine });
    },
    back: () => setOpened((was) => was.slice(0, -1)),
    close: () => setOpened([]),
    leaveFor: (path) => {
      leftDen();
      history.push(path, undefined, { ignoreBlocker: true });
    },
  };
}
