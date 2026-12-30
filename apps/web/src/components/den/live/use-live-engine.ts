import {
  type DenSnapshot,
  type InboxItem,
  isFactoryMode,
  type Snapshot,
  stillRunningInboxId,
} from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useAgentActivity } from "@/components/factory-view/floor/use-activity";
import { useRoleSession } from "@/components/orchestration/role-chat";
import { type CodeDenClient, useClient } from "@/lib/api";
import { useDen } from "@/lib/den";
import { platform } from "@/lib/platform";
import { useEarlierTurns, useSnapshot, useTranscript } from "@/lib/queries";
import { useConnectionStore } from "@/stores/connection";
import { actOf } from "./activity";
import { waitsElsewhere } from "./elsewhere";
import { LiveEngine } from "./engine";
import { resumeFactories, stopFactories } from "./kill-switch";
import type { DenPage, NeedCall } from "./needs";
import { useOpenRequests, useOpenSpecs } from "./use-open-requests";

/** An answer given in the Den, by the same calls as the cards of the full app. */
async function settle(client: CodeDenClient, call: Exclude<NeedCall, { do: "open" }>) {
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
  }
}

/** The managers of the factory projects, by session, with their project's name. */
function managersOf(app: Snapshot | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const project of app?.projects ?? []) {
    const id = app?.roleSessions?.pms[project.id];
    if (id && isFactoryMode(project.autonomyMode)) out.set(id, project.name);
  }
  return out;
}

const workingSessions = (den: DenSnapshot | undefined) =>
  den?.items.flatMap((i) => (i.working && i.activeSessionId ? [i.activeSessionId] : [])) ?? [];

/** Whether the connection to the server is gone: from when it closes until it is open again. */
function useCutOff(): boolean {
  const socket = useConnectionStore((s) => s.socket);
  const [cutOff, setCutOff] = useState(false);
  useEffect(() => {
    if (socket !== "connecting") setCutOff(socket === "closed");
  }, [socket]);
  return cutOff;
}

/** The same list for as long as it holds the same items: the app's snapshot changes all the time. */
function useElsewhere(app: Snapshot | undefined, den: DenSnapshot | undefined): InboxItem[] {
  const [kept, setKept] = useState<InboxItem[]>([]);
  const waiting = useMemo(() => (app ? waitsElsewhere(app, den) : []), [app, den]);
  const isSame = kept.length === waiting.length && kept.every((i, at) => i.id === waiting[at]?.id);
  if (!isSame) setKept(waiting);
  return isSame ? kept : waiting;
}

export interface LiveDen {
  engine: LiveEngine;
  /** Everything a world opens with has arrived. */
  ready: boolean;
  error: Error | null;
  /** How many projects are factories; undefined until that is known. */
  factories: number | undefined;
}

/** CodeDen's real data, for as long as the Den is on screen (§13). */
export function useLiveEngine(): LiveDen {
  const client = useClient();
  const navigate = useNavigate();
  const { data: app } = useSnapshot();
  const den = useDen();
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
  const chat = useTranscript(orchestratorId ?? undefined);
  const earlier = useEarlierTurns(orchestratorId ?? "");

  const managers = useMemo(() => managersOf(app), [app]);
  const askers = useMemo(
    () => [
      ...(orchestratorId ? [orchestratorId] : []),
      ...managers.keys(),
      ...(snapshot?.items.flatMap((i) => i.activeSessionId ?? []) ?? []),
    ],
    [orchestratorId, managers, snapshot],
  );
  const requests = useOpenRequests(askers);
  const specs = useOpenSpecs(snapshot);
  const elsewhere = useElsewhere(app, snapshot);
  const isStuck =
    app?.projects.some((p) => app.inbox.some((i) => i.id === stillRunningInboxId(p.id))) ?? false;

  const actions = {
    send: async (text: string) => {
      await client.orchestration.send("orchestrator", null, { text });
    },
    call: (call: Exclude<NeedCall, { do: "open" }>) => settle(client, call),
    stop: (how: "drain" | "now") => stopFactories(client, how),
    resume: () => resumeFactories(client),
    open: (page: DenPage) => {
      if (page.kind === "url") platform.openExternal(page.url);
      else if (page.kind === "session")
        void navigate({ to: "/sessions/$sessionId", params: { sessionId: page.sessionId } });
      else
        void navigate({
          to: "/projects/$projectId/factory/$itemId",
          params: { projectId: page.projectId, itemId: page.itemId },
        });
    },
    loadEarlier: earlier.load,
    refresh: () => void refetch(),
  };
  // The engine outlives renders, so it calls through to the latest actions.
  const [latest] = useState(() => ({ actions }));
  latest.actions = actions;
  const [engine, setEngine] = useState(() => newEngine(latest));
  useEffect(() => {
    // React may run an effect again after its cleanup (Strict Mode): then a fresh one is needed.
    if (engine.destroyed) setEngine(newEngine(latest));
    return () => engine.destroy();
  }, [engine, latest]);

  // An orchestrator that never spoke has no transcript yet, and one that can't be read must not
  // keep the factories out of sight.
  const ready =
    app !== undefined &&
    snapshot !== undefined &&
    (orchestratorId === null || chat.transcript !== undefined || chat.error !== null);
  const { transcript } = chat;
  const [shown, setShown] = useState<LiveEngine | null>(null);
  useEffect(() => {
    if (!ready || !snapshot || engine.destroyed) return;
    const chatOf = { orchestratorId, transcript };
    const said = { elsewhere, isStuck, offline };
    engine.update({ snapshot, requests, specs, managers, ...said, ...chatOf });
    setShown(engine);
  }, [
    engine,
    ready,
    snapshot,
    requests,
    specs,
    managers,
    elsewhere,
    isStuck,
    offline,
    orchestratorId,
    transcript,
  ]);

  const activity = useAgentActivity(useMemo(() => workingSessions(snapshot), [snapshot]));
  useEffect(() => {
    const told = new Map<string, string>();
    const off = activity.subscribe(() => {
      for (const work of engine.state.works) {
        const sessionId = work.raw.activeSessionId;
        const latestAct = activity.get(sessionId).history[0];
        if (!sessionId || !latestAct || told.get(sessionId) === latestAct.itemId) continue;
        told.set(sessionId, latestAct.itemId);
        engine.activity(sessionId, actOf(latestAct));
      }
    });
    return () => void off();
  }, [activity, engine]);

  return {
    engine,
    ready: shown === engine,
    error: den.error,
    factories: snapshot?.projects.length,
  };
}

/** Actions are read when they are used, so the engine never holds on to a render's. */
function newEngine(latest: { actions: ConstructorParameters<typeof LiveEngine>[0] }): LiveEngine {
  return new LiveEngine({
    send: (text) => latest.actions.send(text),
    call: (call) => latest.actions.call(call),
    stop: (how) => latest.actions.stop(how),
    resume: () => latest.actions.resume(),
    open: (page) => latest.actions.open(page),
    loadEarlier: () => latest.actions.loadEarlier(),
    refresh: () => latest.actions.refresh(),
  });
}
