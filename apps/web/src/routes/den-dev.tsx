import { DEN_WORLDS, type DenWorldId } from "@codeden/contracts";
import { useEffect, useState } from "react";
import { createDemoEngine, type DemoEngine } from "@/components/den/demo/engine";
import { DEMO_SCENES, type DemoSceneId } from "@/components/den/demo/story";
import { DenControls } from "@/components/den/den-controls";
import type { World, WorldHost, WorldSetting } from "@/components/den/model/engine";
import { WorldStage } from "@/components/den/world-stage";

declare global {
  interface Window {
    /** The harness only, never in a production build. */
    __den?: { engine: DemoEngine; world: World | null; host: WorldHost | null };
  }
}

type Theme = "light" | "dark";

/** `scene=document`: a reply with a draft and a command in it. */
const REPLY = `Here's the draft vision:

\`\`\`markdown
# Vision

draw is a simple canvas app. It runs entirely in the browser and is a **personal tool** for one user.

## Goals
- Draw rectangles, ellipses, lines and arrows, and place
  text anywhere
- Select, move, resize and delete what's on the canvas, with undo
  and redo
- Pan and zoom around the canvas
- Keep the drawing after a refresh or closing the tab, saved in
  the browser

## Target users
- Only me, for sketching quick diagrams

## Principles
1. Simple beats complete
2. The canvas comes first, and every tool is one key away

## Out of scope
- A backend, a database, accounts or sign-in
- More than one canvas
- Sharing or working together live

## Quality bar
- The app starts and runs without errors
- A saved drawing still opens after every change

## Protected areas
- The format drawings are saved in
\`\`\`

To look at it yourself:

\`\`\`bash
pnpm install && pnpm dev  # opens on port 5173
\`\`\`

Before it starts:
- **It saves nothing yet:** refreshing the page loses your drawing.
- You merge the first change yourself.

Shall I save it like this?`;

/** `scene=several`: three things wait at once, one of them on a page of its own. */
function openScene(engine: DemoEngine, scene: string): void {
  if (scene === "document") {
    engine.go("quiet");
    engine.takeOver();
    engine.sayMarkdown(REPLY);
    return;
  }
  if (scene !== "several") {
    engine.go(DEMO_SCENES.some((s) => s.id === scene) ? (scene as DemoSceneId) : "quiet");
    return;
  }
  engine.go("needs");
  engine.takeOver();
  const [first, second, third] = engine.state.works.filter((w) => w.state === "working");
  if (first)
    engine.raise(
      first.id,
      {
        kind: "answer",
        question: "Which name should the button carry?",
        detail: null,
        options: [
          { id: "save", label: "Save for later", primary: true },
          { id: "keep", label: "Keep my cart", hint: "Warmer, and a little longer" },
        ],
      },
      `${first.title} (#${first.number}) has a question. Which name should the button carry?`,
    );
  if (second)
    engine.raise(
      second.id,
      {
        kind: "merge",
        question: `Review and merge PR #${(second.number ?? 0) + 200}`,
        detail: "Every check passed. This project leaves the merge to you.",
        options: [{ id: "open", label: "Open the pull request", primary: true, opens: true }],
      },
      `${second.title} (#${second.number}) is ready for you to merge.`,
    );
  if (third)
    engine.raise(
      third.id,
      {
        kind: "retry",
        question: "Try again?",
        detail: null,
        options: [
          { id: "retry", label: "Try again", primary: true },
          { id: "dismiss", label: "Drop it" },
        ],
      },
      `${third.title} (#${third.number}) stopped. Shall I try again?`,
    );
}

/**
 * Where the worlds are built, against the scripted engine (development only):
 * `/den/dev?world=lights&scene=busy&theme=dark&factory=dark&motion=reduced`.
 * `scene` is one of the story's scenes, `several` for three needs at once, or `document`. `paused=1` starts
 * without the clock. Alt+1 to 7 opens a scene, Alt+T changes the theme, Alt+M the motion, Alt+F the
 * factory and Alt+P plays or pauses. `window.__den` holds the engine, the world and its host.
 */
export function DenDevPage() {
  const [query] = useState(() => new URLSearchParams(window.location.search));
  const asked = query.get("world") ?? "plain";
  const [world, setWorld] = useState<DenWorldId | "plain">(
    DEN_WORLDS.find((w) => w === asked) ?? "plain",
  );
  const [theme, setTheme] = useState<Theme>(query.get("theme") === "light" ? "light" : "dark");
  const [reduced, setReduced] = useState(
    query.get("motion")
      ? query.get("motion") === "reduced"
      : window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [failure, setFailure] = useState<string | null>(null);
  const [controls] = useState(() => document.createElement("div"));
  const [panelOpen, setPanelOpen] = useState(false);
  const [worldSettings, setWorldSettings] = useState<WorldSetting[]>([]);
  const openFullApp = () => console.info("[den] open the full app");
  const [engine, setEngine] = useState<DemoEngine | null>(null);

  useEffect(() => {
    const made = createDemoEngine({
      factory: query.get("factory") === "software" ? "software" : "dark",
      autostart: false,
    });
    openScene(made, query.get("scene") ?? "quiet");
    if (query.get("paused") !== "1") made.play();
    window.__den = { engine: made, world: null, host: null };
    setEngine(made);
    return () => {
      made.destroy();
      delete window.__den;
    };
  }, [query]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  useEffect(() => {
    if (!engine) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      const scene = DEMO_SCENES[Number(/^Digit([1-7])$/.exec(event.code)?.[1]) - 1];
      if (scene) engine.go(scene.id);
      else if (event.code === "KeyT") setTheme((t) => (t === "dark" ? "light" : "dark"));
      else if (event.code === "KeyM") setReduced((r) => !r);
      else if (event.code === "KeyF")
        engine.setFactory(engine.state.factory === "dark" ? "software" : "dark");
      else if (event.code === "KeyP") engine.playing ? engine.pause() : engine.play();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine]);

  if (!engine) return null;
  return (
    <div className="fixed inset-0 bg-background text-foreground">
      <WorldStage
        engine={engine}
        world={world}
        theme={theme}
        reduced={reduced}
        controls={controls}
        panelOpen={panelOpen}
        onSettings={setWorldSettings}
        openFullApp={openFullApp}
        onFailed={(id, reason) => {
          console.error(`[den] ${id} failed`, reason);
          setFailure(`${id}: ${reason instanceof Error ? reason.message : String(reason)}`);
          if (id !== "plain") setWorld("plain");
        }}
        onMounted={(made, host) => {
          if (window.__den) Object.assign(window.__den, { world: made, host });
        }}
      />
      {failure && (
        <p role="alert" className="absolute top-2 left-2 text-xs text-destructive">
          {failure}
        </p>
      )}
      <DenControls
        into={controls}
        open={panelOpen}
        onOpenChange={setPanelOpen}
        world={world}
        onWorld={setWorld}
        worldSettings={worldSettings}
        openFullApp={openFullApp}
      />
    </div>
  );
}
