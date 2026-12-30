import {
  type DenSnapshot,
  type InboxItem,
  isFactoryMode,
  type QueuedMessage,
  type Snapshot,
  stillRunningInboxId,
} from "@codeden/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useAgentActivity } from "@/components/factory-view/floor/use-activity";
import { useRoleSession } from "@/components/orchestration/role-chat";
import { type CodeDenClient, useClient } from "@/lib/api";
import type { useDen } from "@/lib/den";
import { useEarlierTurns, useSnapshot, useTranscript } from "@/lib/queries";
import { queueEventSession, queueKey } from "@/lib/queue";
import { onLiveEvent } from "@/lib/realtime";
import { useConnectionStore } from "@/stores/connection";
import type { Room } from "../model/room";
import { useScope } from "../model/scope";
import { troubleText } from "../model/trouble";
import { giveBack } from "../talk/message-field";
import { actOf } from "./activity";
import type { AtWork } from "./doing";
import { isAskedHere, waitsElsewhere } from "./elsewhere";
import { resumeFactories, stopFactories } from "./kill-switch";
import type { DenPage, LiveNeed, SettlingCall } from "./needs";
import type { Everything, LiveActions } from "./ports";
import { Rooms } from "./rooms";
import { useOpenRequests, useOpenSpecs } from "./use-open-requests";

/** An answer given in the Den, by the same calls as the cards of the full app. */
async function settle(client: CodeDenClient, call: SettlingCall) {
  switch (call.do) {
    case "respond":
      return client.respond(call.sessionId, call.requestId, call.response);
    case "retry":
      await client.factory.retry(call.projectId, call.itemId, {});
      return;
    case "dismiss":
      await client.factory.dismiss(call.projectId, call.itemId);
      return;
    case "approve_spec":
      await client.factory.decideSpec(call.projectId, call.itemId, {
        decision: "approve",
        version: call.version,
      });
      return;
    case "change_spec":
      await client.factory.decideSpec(call.projectId, call.itemId, {
        decision: "request_changes",
        feedback: call.feedback,
        version: call.version,
      });
      return;
    case "merge": {
      const { merged } = await client.github.merge(call.prId, { method: "squash", sha: call.sha });
      if (!merged) throw new Error("The pull request didn't merge.");
      return;
    }
    case "close_pull_request":
      await client.github.closePr(call.prId);
  }
}

/** The projects that were started here and are no factory yet. */
const settingUpIn = (app: Snapshot | undefined) =>
  (app?.settings.den.settingUp ?? []).flatMap((id) => {
    const project = app?.projects.find((p) => p.id === id);
    if (!project || isFactoryMode(project.autonomyMode)) return [];
    return [{ id, name: project.name }];
  });

/** The managers of the factories, and of the projects that are being set up here, by session. */
function managersOf(app: Snapshot | undefined): Everything["managers"] {
  const here = new Set(app?.settings.den.settingUp);
  const out = new Map<string, { projectId: string; name: string }>();
  for (const { id: projectId, name, autonomyMode } of app?.projects ?? []) {
    const id = app?.roleSessions?.pms[projectId];
    if (id && (isFactoryMode(autonomyMode) || here.has(projectId)))
      out.set(id, { projectId, name });
  }
  return out;
}

const stuckIn = (app: Snapshot | undefined): string[] => {
  const open = new Set(app?.inbox.map((i) => i.id));
  return (app?.projects ?? []).flatMap((p) => (open.has(stillRunningInboxId(p.id)) ? [p.id] : []));
};

/** Whether the connection to the server is gone: from when it closes until it is open again. */
function useCutOff(): boolean {
  const socket = useConnectionStore((s) => s.socket);
  const [cutOff, setCutOff] = useState(false);
  useEffect(() => {
    if (socket !== "connecting") setCutOff(socket === "closed");
  }, [socket]);
  return cutOff;
}

/** Every session that works right now, except the orchestrator's: its turn is in its chat. */
function atWorkIn(app: Snapshot | undefined): AtWork[] {
  const projects = new Map(app?.projects.map((p) => [p.id, p]));
  return (app?.sessions ?? []).flatMap((s): AtWork[] => {
    const project = projects.get(s.projectId ?? "");
    const isWorking = s.status === "running" || s.status === "starting";
    if (!project || !isWorking || s.archivedAt || s.role === "orchestrator") return [];
    const { id, name } = project;
    return [
      {
        sessionId: s.id,
        isManager: s.role === "pm",
        title: s.title,
        project: { id, name },
      },
    ];
  });
}

/** The same value for as long as it says the same: the app's snapshot changes all the time. */
function useSame<T>(value: T): T {
  const key = JSON.stringify(value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is what `value` says.
  return useMemo(() => value, [key]);
}

/** The same list for as long as it holds the same items: the app's snapshot changes all the time. */
function useElsewhere(app: Snapshot | undefined, den: DenSnapshot | undefined): InboxItem[] {
  const [kept, setKept] = useState<InboxItem[]>([]);
  const waiting = useMemo(() => (app ? waitsElsewhere(app, den) : []), [app, den]);
  const isSame = kept.length === waiting.length && kept.every((i, at) => i.id === waiting[at]?.id);
  if (!isSame) setKept(waiting);
  return isSame ? kept : waiting;
}

/**
 * What the person said in a chat that waits for a turn to end. Told as well when CodeDen gives
 * such a message up, because the turn before it was stopped (`onDropped`).
 */
function useQueued(sessionId: string | null, onDropped: (text: string) => void) {
  const client = useClient();
  const queryClient = useQueryClient();
  const dropped = useEffectEvent(onDropped);
  useEffect(() => {
    if (!sessionId) return;
    return onLiveEvent((env) => {
      if (queueEventSession(env) !== sessionId) return;
      if (env.type === "message.dequeued" && env.payload.reason === "dropped") {
        const { messageId } = env.payload;
        const known = queryClient.getQueryData<QueuedMessage[]>(queueKey(sessionId));
        const message = known?.find((m) => m.id === messageId);
        // At once, or it would be taken for one that still waits until the queue is read again.
        queryClient.setQueryData<QueuedMessage[]>(
          queueKey(sessionId),
          known?.filter((m) => m !== message),
        );
        if (message?.from === "user") dropped(message.input.text);
      }
      void queryClient.invalidateQueries({ queryKey: queueKey(sessionId) });
    });
  }, [queryClient, sessionId]);
  return useQuery({
    queryKey: queueKey(sessionId ?? ""),
    queryFn: () => client.queue.list(sessionId ?? ""),
    enabled: sessionId !== null,
  }).data;
}

export interface LiveDen {
  engine: Rooms;
  /** Everything a world opens with has arrived. */
  ready: boolean;
  error: Error | null;
  /** How many projects are factories; undefined until that is known. */
  factories: number | undefined;
  /** All of them, whichever is shown. */
  snapshot: DenSnapshot | undefined;
}

/** CodeDen's real data, for as long as the Den is on screen (§13). */
export function useLiveEngine({
  den,
  room,
  show,
  startNew,
  leaveNew,
  open,
}: {
  den: ReturnType<typeof useDen>;
  /** What the Den shows, and whom one talks to there. */
  room: Room;
  show: (projectId: string | null) => void;
  startNew: () => void;
  leaveNew: () => void;
  /** Shows what an option opens. */
  open: (page: DenPage, need: LiveNeed, engine: Rooms) => void;
}): LiveDen {
  const client = useClient();
  const { data: app } = useSnapshot();
  const snapshot = den.data;
  const refetch = den.refetch;
  const cutOff = useCutOff();
  // A snapshot that can't be read any more is as old as one behind a lost connection.
  const offline = cutOff || den.isError;
  // Nothing may have changed meanwhile, but only a fresh answer says so.
  useEffect(() => {
    if (!cutOff) return;
    return () => void refetch();
  }, [cutOff, refetch]);

  const orchestrator = useRoleSession("orchestrator", null);
  const orchestratorId = orchestrator?.id ?? null;
  const manager = useRoleSession("pm", room.projectId ?? "");
  const chatOf = room.projectId ? manager : room.isNew ? undefined : orchestrator;
  const chatId = chatOf?.id ?? null;
  const { transcript, error: chatError, isCurrent } = useTranscript(chatId ?? undefined);
  const earlier = useEarlierTurns(chatId ?? "");

  const managers = useMemo(() => managersOf(app), [app]);
  const settingUp = useSame(settingUpIn(app));
  const stuckIds = useSame(stuckIn(app));
  const stuck = useMemo(() => new Set(stuckIds), [stuckIds]);
  const askers = useSame(
    app?.inbox.flatMap((i) =>
      i.sessionId && isAskedHere(i, app, snapshot) ? [i.sessionId] : [],
    ) ?? [],
  );
  const requests = useOpenRequests(askers);
  const specs = useOpenSpecs(snapshot);
  const elsewhere = useElsewhere(app, snapshot);
  const atWork = useSame(atWorkIn(app));

  const actions: LiveActions = {
    send: async (text, { projectId }) => {
      const role = projectId ? "pm" : "orchestrator";
      await client.orchestration.send(role, projectId, { text }, "queue");
    },
    call: (call) => settle(client, call),
    stop: (how, projectId) => stopFactories(client, how, projectId),
    resume: (projectId) => resumeFactories(client, projectId),
    show,
    startNew,
    leaveNew,
    makeProject: async (name, idea) => {
      const { id, name: called } = await client.newDenProject(name);
      useScope.setState({ made: { id, name: called } });
      const passing = engine.begin(id, idea);
      show(id);
      // The project is there, so the words are given back to them in its room.
      passing.catch((error: Error) => {
        const trouble = `${called} is there, but this didn't reach its project manager.`;
        giveBack(engine.roomOf(id), idea, troubleText(trouble, error));
      });
    },
    open: (page, need) => open(page, need, engine),
    loadEarlier: earlier.load,
    refresh: () => void refetch(),
  };
  // The engine outlives renders, so it calls through to the latest actions.
  const [latest] = useState(() => ({ actions, room }));
  latest.actions = actions;
  latest.room = room;
  const [engine, setEngine] = useState(() => newRooms(latest));
  useEffect(() => {
    // React may run an effect again after its cleanup (Strict Mode): then a fresh one is needed.
    if (engine.destroyed) setEngine(newRooms(latest));
    return () => engine.destroy();
  }, [engine, latest]);

  const queued = useQueued(chatId, (text) => {
    if (engine.unsent(text))
      giveBack(engine.room, text, "That wasn't read: what ran before it was stopped.");
  });

  const everything = useMemo(
    (): Everything | null =>
      snapshot
        ? {
            snapshot,
            requests,
            specs,
            managers,
            settingUp,
            orchestratorId,
            atWork,
            elsewhere,
            stuck,
            offline,
          }
        : null,
    [
      snapshot,
      requests,
      specs,
      managers,
      settingUp,
      orchestratorId,
      atWork,
      elsewhere,
      stuck,
      offline,
    ],
  );
  // Whoever never spoke has no transcript yet, and one that can't be read must not keep the
  // factories out of sight.
  const isLoaded =
    app !== undefined && (chatId === null || isCurrent || (chatError !== null && !transcript));
  const [shown, setShown] = useState<Rooms | null>(null);
  useEffect(() => {
    if (!everything || engine.destroyed) return;
    // The project is shown at once, and what was said there as soon as it is here.
    engine.update(everything, room, { sessionId: chatId, transcript, isLoaded, queued });
    if (isLoaded) setShown(engine);
  }, [engine, everything, room, chatId, transcript, isLoaded, queued]);

  const activity = useAgentActivity(useMemo(() => atWork.map((a) => a.sessionId), [atWork]));
  const [told] = useState(() => new Map<string, { itemId: string; text: string }>());
  useEffect(() => {
    const tell = () => {
      for (const { sessionId } of atWork) {
        const latestAct = activity.get(sessionId).history[0];
        const was = told.get(sessionId);
        // A tool call begins before its words are known: they follow as more of the same.
        if (!latestAct || (was?.itemId === latestAct.itemId && was.text === latestAct.text))
          continue;
        told.set(sessionId, latestAct);
        const isNew = !latestAct.past && was?.itemId !== latestAct.itemId;
        engine.activity(sessionId, actOf(latestAct), isNew);
      }
    };
    // What was known before this began to listen is told as something that goes on.
    tell();
    const off = activity.subscribe(tell);
    return () => void off();
  }, [activity, atWork, engine, told]);

  return {
    engine,
    ready: shown === engine,
    error: den.error,
    factories: snapshot?.projects.length,
    snapshot,
  };
}

/** Actions are read when they are used, so the rooms never hold on to a render's. */
function newRooms(latest: { actions: LiveActions; room: Room }): Rooms {
  return new Rooms(
    {
      send: (text, room) => latest.actions.send(text, room),
      call: (call) => latest.actions.call(call),
      stop: (how, projectId) => latest.actions.stop(how, projectId),
      resume: (projectId) => latest.actions.resume(projectId),
      show: (projectId) => latest.actions.show(projectId),
      startNew: () => latest.actions.startNew(),
      leaveNew: () => latest.actions.leaveNew(),
      makeProject: (name, idea) => latest.actions.makeProject(name, idea),
      open: (page, need) => latest.actions.open(page, need),
      loadEarlier: () => latest.actions.loadEarlier(),
      refresh: () => latest.actions.refresh(),
    },
    latest.room,
  );
}
