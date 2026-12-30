import type { Tutorial, TutorialProblem } from "@codeden/contracts";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useClient } from "@/lib/api";
import { useAskedModeStore } from "@/lib/asked-mode";
import { usePageHidden } from "@/lib/page-hidden";
import { platform } from "@/lib/platform";
import { onLiveEvent } from "@/lib/realtime";
import type { LiveEngine } from "../live/engine";
import { usePicked } from "../model/picked-factory";
import type { Pointed } from "../pointing";
import { openApp } from "./app-window";
import { GuidedEngine } from "./guided-engine";
import { useTutorialStart } from "./start";

const tutorialKey = ["tutorial"] as const;
/** Events move it; this only catches what a lost connection missed. */
const REFRESH_MS = 20_000;

/** The tutorial as the server has it, kept current by its events. */
export function useTutorialData() {
  const client = useClient();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      onLiveEvent((env) => {
        if (env.type === "tutorial.updated")
          queryClient.setQueryData<Tutorial | null>(tutorialKey, (was) =>
            newer(was ?? null, env.payload.tutorial),
          );
      }),
    [queryClient],
  );
  const hidden = usePageHidden();
  return useQuery({
    queryKey: tutorialKey,
    queryFn: () => client.tutorial.get(),
    refetchInterval: (q) => (!hidden && q.state.data?.status === "active" ? REFRESH_MS : false),
  });
}

/** Answers and events cross each other: the later state counts, and the later tutorial. */
function newer(was: Tutorial | null, next: Tutorial | null): Tutorial | null {
  if (!was || !next) return next;
  const by = was.id === next.id ? "updatedAt" : "createdAt";
  return was[by] > next[by] ? was : next;
}

/** Keeps what an answer came to, for everyone who shows the tutorial. */
export function keepTutorial(queryClient: QueryClient, next: Tutorial | null): void {
  queryClient.setQueryData<Tutorial | null>(tutorialKey, (was) => newer(was ?? null, next));
}

export interface TutorialInDen {
  /** The engine for the world: the live one, with the guide in its conversation. */
  engine: GuidedEngine;
  tutorial: Tutorial | null;
  /** Known, whatever it is: before that the Den would open without it. */
  ready: boolean;
  /** Whether the Den shows it: it goes on, or it ended here and its last words are on screen. */
  isHere: boolean;
  /** What the guide is talking about, which lights up. */
  pointed: Pointed | null;
  /** What is being fixed beside the conversation, in a terminal. */
  fixing: TutorialProblem["fix"];
  closeFix: () => void;
  /** Whether the person is choosing who does the work. */
  choosing: boolean;
  closeChoosing: () => void;
}

/** The tutorial in the Den: its guide in the conversation, and what its answers open. */
export function useTutorial(
  inner: LiveEngine,
  { openFullApp, openPanel }: { openFullApp: () => void; openPanel: () => void },
): TutorialInDen {
  const client = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data, isFetched } = useTutorialData();
  const tutorial = data ?? null;
  const [fixing, setFixing] = useState<TutorialProblem["fix"]>(null);
  const [choosing, setChoosing] = useState(false);

  const keep = (next: Tutorial | null) => {
    keepTutorial(queryClient, next);
    return next;
  };
  const actions = {
    answer: async (request: Parameters<typeof client.tutorial.answer>[0]) =>
      keep(await client.tutorial.answer(request)),
    open: (what: Parameters<GuidedOpen>[0], t: Tutorial): string | null => {
      if (what === "full_app") openFullApp();
      else if (what === "panel") {
        usePicked.setState({ projectId: t.projectId });
        openPanel();
      } else if (what === "agents") setChoosing(true);
      else if (what === "settings") void navigate({ to: "/settings" });
      else if (what === "fix") setFixing(t.problem?.fix ?? null);
      else if (what === "app") return openApp(t.appUrl);
      else platform.openExternal(what.url);
      return null;
    },
  };
  // The engine outlives renders, so it calls through to the latest actions.
  const [latest] = useState(() => ({ actions }));
  latest.actions = actions;
  const [engine, setEngine] = useState(() => guided(inner, latest));
  useEffect(() => {
    if (engine.destroyed || engine.inner !== inner) setEngine(guided(inner, latest));
    return () => engine.destroy();
  }, [engine, inner, latest]);
  useEffect(() => {
    if (!engine.destroyed) engine.take(tutorial);
  }, [engine, tutorial]);

  const wanted = useTutorialStart((s) => s.wanted);
  useEffect(() => {
    if (!wanted) return;
    useTutorialStart.setState({ wanted: false });
    client.tutorial.open().then(
      (next) => queryClient.setQueryData(tutorialKey, next),
      (error: Error) => inner.note(`The tutorial couldn't start. ${error.message}`),
    );
  }, [wanted, client, queryClient, inner]);

  const closeFix = () => {
    setFixing(null);
    // The terminal is closed: whatever was done in it is looked at now.
    if (tutorial?.status === "active" && tutorial.problem)
      actions
        .answer({ tutorialId: tutorial.id, step: tutorial.step, answer: { do: "check" } })
        .catch(() => {});
  };
  const [here, setHere] = useState<string | null>(null);
  const isActive = tutorial?.status === "active";
  if (isActive && here !== tutorial.id) setHere(tutorial.id);
  const isHere = isActive || (tutorial?.status === "ended" && here === tutorial.id);
  const pointed = useSyncExternalStore(engine.subscribe, () => engine.pointed);
  // The panel shows the factory it is about, however the person opens it.
  const projectId = tutorial?.projectId ?? null;
  useEffect(() => {
    if (pointed !== "dark") return;
    usePicked.setState({ projectId });
    useAskedModeStore.setState({ projectId, mode: "dark_factory" });
    return () => useAskedModeStore.setState({ projectId: null, mode: null });
  }, [pointed, projectId]);
  return {
    engine,
    tutorial,
    ready: isFetched,
    isHere,
    pointed,
    fixing,
    closeFix,
    choosing,
    closeChoosing: () => setChoosing(false),
  };
}

type GuidedOpen = ConstructorParameters<typeof GuidedEngine>[1]["open"];

function guided(
  inner: LiveEngine,
  latest: { actions: ConstructorParameters<typeof GuidedEngine>[1] },
): GuidedEngine {
  return new GuidedEngine(inner, {
    answer: (request) => latest.actions.answer(request),
    open: (what, t) => latest.actions.open(what, t),
  });
}
