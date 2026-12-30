/**
 * Heavy parts that only some panels need, each loaded from its own chunk the first time it
 * renders, so the terminal, the diff viewer and the code editor stay out of the entry chunk that
 * every first load downloads (see `apps/web/README.md`). Import these, not the modules behind
 * them; `apps/web/test/entry-chunk.test.ts` fails when a heavy library becomes reachable from the
 * entry again.
 */
import { lazyComponent } from "@/components/common/lazy-component";
import { Skeleton } from "@/components/ui/skeleton";

/** The terminal (`@xterm/xterm`). */
export const TerminalView = lazyComponent(() =>
  import("@/components/workbench/terminal-view").then((m) => m.TerminalView),
);

/** The right panel's Diff tab (`@pierre/diffs`). */
export const DiffPanel = lazyComponent(() =>
  import("@/components/workbench/diff-panel").then((m) => m.DiffPanel),
);

/** The right panel's Files tab (`@pierre/diffs`). */
export const FilesPanel = lazyComponent(() =>
  import("@/components/workbench/files-panel").then((m) => m.FilesPanel),
);

/** The code editor (`@codemirror/*`). */
export const CodeEditor = lazyComponent(() =>
  import("@/components/editor/code-editor").then((m) => m.CodeEditor),
);

/** The Factory view's Floor mode, a 3D workshop (`three`): loaded only when Floor is on. */
export const FloorScene = lazyComponent(() =>
  import("@/components/factory-view/floor/floor-scene").then((m) => m.FloorScene),
);

/** What the Den's settings cog opens: the world, and every factory's settings. */
export const DenSettings = lazyComponent(() =>
  import("@/components/den/settings/den-settings").then((m) => m.DenSettings),
);

/** What the Den opens: a decision too big for the conversation, and any page of CodeDen. */
export const DenWindow = lazyComponent(
  () => import("@/components/den/window/den-window").then((m) => m.DenWindow),
  null,
);

/** Who does what, beside the tutorial. */
export const AgentDefaultsDialog = lazyComponent(() =>
  import("@/components/settings/agent-defaults").then((m) => m.AgentDefaultsDialog),
);

/** The Den's introduction, on the scripted engine: once, and when it is asked for again. */
export const DenIntroduction = lazyComponent(
  () => import("@/components/den/welcome/introduction").then((m) => m.Introduction),
  null,
);

/** The one-time invitation to the Den on Home, in the place it will fill. */
export const DenInvitation = lazyComponent(
  () => import("@/components/den/welcome/invitation").then((m) => m.Invitation),
  <div className="h-[25rem] sm:h-[17.5rem]" />,
);

/** Setup's last question, with a living picture of each view. */
export const FirstView = lazyComponent(
  () => import("@/components/den/welcome/first-view").then((m) => m.FirstView),
  <Skeleton className="h-96 w-full rounded-xl" />,
);

/** One file's diff from a patch (`@pierre/diffs`), such as a pull request's changed file. */
export const PatchDiff = lazyComponent(
  () => import("@pierre/diffs/react").then((m) => m.PatchDiff),
  <Skeleton className="m-2 h-16" />,
);

/** The diff between two versions of a file (`@pierre/diffs`). */
export const MultiFileDiff = lazyComponent(
  () => import("@pierre/diffs/react").then((m) => m.MultiFileDiff),
  <Skeleton className="m-2 h-16" />,
);
