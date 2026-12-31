import type { OwnerGrantCover, OwnerNamed } from "@codeden/contracts";
import type { z } from "zod";
import type { Rule } from "./control-rules";
import type { Doc } from "./docs";

/**
 * Everything the owner can change in the web app that a manager can change for them: one row per
 * control (`controls.ts` lists them), with the route behind it. `owner_change` (`tools-changes.ts`) reads that list and
 * nothing else, and `controls-excluded.ts` says what is left out and why; a test holds the two
 * together against every route the app has.
 */
export interface Control {
  name: string;
  /** One line for the manager: what it does. */
  what: string;
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  /** The route, with `:project`, `:id` and `:item` filled from the call. */
  path: string;
  /** Whose project the change is in (`targets.ts`), which the grant must reach. */
  target: Target;
  /** The route's own request, shown to the manager; absent: the action takes no `change`. */
  body?: z.ZodType;
  /** The only top-level keys of `change` a manager may send, when that is less than the route. */
  keys?: readonly string[];
  /** What it always needs; `settings` when left out. */
  covers?: readonly OwnerGrantCover[];
  /** What it needs on top, by what the change does. */
  rule?: Rule;
  /** What of the change the owner's words must name themselves, and don't (`named-changes.ts`). */
  unnamed?: (change: Doc, now: Doc, named: OwnerNamed) => string[];
  /** Where the value is read before and after, for the rules and the owner's message. */
  read?: { path: string; of?: (answer: Doc) => Doc };
  /** The route replaces everything: the change is laid over the current value first. */
  whole?: boolean;
}

export type Target =
  | "app"
  | "project"
  | "session"
  | "automation"
  | "automation_in_project"
  | "automation_new"
  | "automation_run"
  | "inbox"
  | "inbox_many"
  | "conflict";
