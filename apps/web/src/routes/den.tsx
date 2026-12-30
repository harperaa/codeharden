import { type DenWorldId, isFactoryMode } from "@codeden/contracts";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { PanelLoading, ReloadPrompt } from "@/components/common/lazy-component";
import { DenControls } from "@/components/den/den-controls";
import { NoFactory, NotLoaded } from "@/components/den/empty";
import { useLiveEngine } from "@/components/den/live/use-live-engine";
import type { WorldSetting } from "@/components/den/model/engine";
import { troubleText } from "@/components/den/model/trouble";
import { usePointing } from "@/components/den/pointing";
import { FixDialog } from "@/components/den/tutorial/fix-dialog";
import { Shelf } from "@/components/den/tutorial/shelf";
import { startTutorial } from "@/components/den/tutorial/start";
import { useTutorial } from "@/components/den/tutorial/use-tutorial";
import { useDenAttention } from "@/components/den/use-den-attention";
import { useWorld } from "@/components/den/use-world";
import type { LessonEnd } from "@/components/den/welcome/lesson";
import { useIntroduction } from "@/components/den/welcome/use-introduction";
import { WorkList } from "@/components/den/work-list";
import { WorldStage } from "@/components/den/world-stage";
import { AgentDefaultsDialog, DenIntroduction } from "@/components/on-demand";
import { useClient } from "@/lib/api";
import { enteredDen, leftDen, pageLeft, rememberHomeView } from "@/lib/home-view";
import { usePrefersReducedMotion } from "@/lib/motion";
import { useSnapshot } from "@/lib/queries";
import { matchesCombo, shortcut } from "@/lib/shortcuts";
import { useComposerBounds } from "@/lib/toast-placement";
import { useResolvedTheme } from "@/stores/theme";

/**
 * The Den (§13): every factory project at once, full screen, around the orchestrator's chat. The
 * chosen world draws it; this page gives it the data, the one settings cog and a way out, and
 * steps in when a world can't run here.
 */
export function DenPage() {
  const client = useClient();
  const router = useRouter();
  const { data: app } = useSnapshot();
  const { engine, ready, error, factories } = useLiveEngine();
  const theme = useResolvedTheme();
  const reduced = usePrefersReducedMotion();
  const [controls] = useState(() => document.createElement("div"));
  const [panelOpen, setPanelOpen] = useState(false);
  const [worldSettings, setWorldSettings] = useState<WorldSetting[]>([]);
  const settings = app?.settings;
  const introduction = useIntroduction(settings);
  const saveWorld = (next: DenWorldId, name: string) => {
    client.updateSettings({ den: { world: next } }).catch((e: Error) => {
      engine.note(troubleText(`I couldn't save ${name} as your choice.`, e));
    });
  };
  const shown = useWorld(settings?.den.world, saveWorld);
  const { world, instead, outdated, choose, onFailed } = shown;

  const openFullApp = () => {
    if (introduction.on) introduction.end();
    openPage(pageLeft());
  };
  const openPage = (path: string) => {
    leftDen();
    router.history.push(path);
  };
  useDenAttention(openPage);
  const leave = useEffectEvent(openFullApp);
  const guide = useTutorial(engine, {
    openFullApp,
    // Once the world has put the keyboard back: focus moving elsewhere would close it again.
    openPanel: () => void setTimeout(() => setPanelOpen(true), 0),
  });
  usePointing(introduction.on ? null : guide.pointed);
  const step = guide.tutorial?.step;
  const [stepBefore, setStepBefore] = useState(step);
  if (step !== stepBefore) {
    setStepBefore(step);
    // Switched in the panel, as asked: what comes of it is said and seen beside it.
    if (stepBefore === "dark") setPanelOpen(false);
  }

  useEffect(enteredDen, []);
  useEffect(() => {
    if (!settings) return;
    rememberHomeView(settings.den.home);
    // Whoever is here has found it: the one-time invitation has nothing left to say.
    if (!settings.den.invitedAt)
      client.updateSettings({ den: { invitedAt: new Date().toISOString() } }).catch(() => {});
  }, [settings, client]);

  // The way in from the full app is also the way back.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!matchesCombo(event, shortcut("den").combo) || event.defaultPrevented) return;
      event.preventDefault();
      leave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Why it isn't the chosen world, said once in the conversation that is on screen. The
  // introduction says it in its own.
  const why = instead?.why ?? null;
  const told = useRef<string | null>(null);
  const isOpen = ready && guide.ready && !introduction.on && (factories !== 0 || guide.isHere);
  useEffect(() => {
    if (why === null) told.current = null;
    if (why === null || !isOpen || told.current === why) return;
    told.current = why;
    engine.note(why);
  }, [engine, isOpen, why]);

  /** From the example to what is real, said once so nobody mistakes one for the other. */
  const endIntroduction = (how: LessonEnd) => {
    introduction.end();
    if (how === "tutorial") startTutorial();
    else if (factories) {
      const own = "This is your own factory. What you ask for here gets built.";
      engine.note(why ? `${why} ${own}` : own);
      told.current = why;
    }
  };

  if (outdated)
    return (
      <div className="fixed inset-0 bg-background">
        <ReloadPrompt />
      </div>
    );
  if (introduction.on) {
    const own = app?.projects.filter((p) => isFactoryMode(p.autonomyMode)) ?? [];
    return (
      // The ground the pictures of the Den stand on, so walking into one never flashes.
      <div
        className="fixed inset-0 overflow-hidden bg-[#e9ebee] text-foreground dark:bg-[#07080b]"
        data-testid="den"
      >
        <h1 className="sr-only">The Den, an example</h1>
        <DenIntroduction
          world={world}
          theme={theme}
          reduced={reduced}
          factory={own.some((p) => p.autonomyMode === "dark_factory") ? "dark" : "software"}
          factories={own.map((p) => p.name)}
          onWorld={choose}
          instead={instead}
          onFailed={onFailed}
          openFullApp={openFullApp}
          onEnd={endIntroduction}
        />
      </div>
    );
  }
  // The tutorial builds the first factory right here.
  if (factories === 0 && !guide.isHere)
    return <NoFactory onLeave={openFullApp} onTutorial={startTutorial} />;
  if (!ready && error) return <NotLoaded error={error} onLeave={openFullApp} />;
  return (
    <div className="fixed inset-0 overflow-hidden bg-background text-foreground" data-testid="den">
      <h1 className="sr-only">The Den</h1>
      <Foot />
      {ready && guide.ready ? (
        <>
          <WorldStage
            engine={guide.engine}
            world={world}
            theme={theme}
            reduced={reduced}
            controls={controls}
            panelOpen={panelOpen}
            keepControls={guide.pointed !== null}
            onSettings={setWorldSettings}
            openFullApp={openFullApp}
            openPage={openPage}
            onFailed={onFailed}
          />
          <WorkList engine={engine} />
          <DenControls
            into={controls}
            open={panelOpen}
            onOpenChange={setPanelOpen}
            world={world}
            onWorld={choose}
            instead={instead}
            worldSettings={worldSettings}
            openFullApp={openFullApp}
            onReplay={() => {
              setPanelOpen(false);
              introduction.replay();
            }}
            closePanel={() => setPanelOpen(false)}
          />
          {guide.tutorial && (
            <Shelf tutorial={guide.tutorial} onTrouble={(text) => engine.note(text)} />
          )}
          <FixDialog fix={guide.fixing} onClose={guide.closeFix} />
          {guide.choosing && (
            <AgentDefaultsDialog
              open
              onClose={guide.closeChoosing}
              jobs={["agent", "docs", "reviewer", "scout"]}
            />
          )}
        </>
      ) : (
        <PanelLoading />
      )}
    </div>
  );
}

/** Where the worlds have their controls, along the bottom: notices stand above it. */
function Foot() {
  const box = useRef<HTMLDivElement>(null);
  useComposerBounds(box);
  return (
    <div ref={box} aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-20" />
  );
}
