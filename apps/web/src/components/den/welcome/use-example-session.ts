import type { PipelineStep } from "@codeden/contracts";
import { useEffect, useState } from "react";
import type { DenEngine, DenWork } from "../model/engine";

/** The work in flight as the full app lists it: one session each, those still waiting last. */
export function useWorks(engine: DenEngine): DenWork[] {
  const [works, setWorks] = useState(() => inFlight(engine));
  useEffect(() => {
    const look = () => setWorks(inFlight(engine));
    look();
    const offs = (["filed", "step", "needs", "settled", "failed", "shipped", "reset"] as const).map(
      (name) => engine.on(name, look),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [engine]);
  return works;
}

const inFlight = ({ state }: DenEngine) =>
  state.works
    .filter((w) => w.state !== "done" && w.state !== "dropped")
    .sort((a, b) => Number(a.state === "waiting") - Number(b.state === "waiting"));

export interface OpenSession {
  work: DenWork | null;
  /** What its agent did, newest last. */
  steps: { id: number; label: string }[];
  /** The lines its edits changed, as far as a picture shows them. */
  edits: { id: number; width: number; tone: "add" | "cut" | "same" }[];
}

const DID: Partial<Record<PipelineStep, string>> = {
  analyze: "Planned the change",
  reproduce: "Reproduced the bug",
  implement: "Built it",
  review: "Reviewed it",
};
const STEPS_SHOWN = 7;
const LINES_SHOWN = 26;

/** One of the sessions, open: its agent's tool calls as they happen, until it is merged. */
export function useOpenSession(engine: DenEngine): OpenSession {
  const [session, setSession] = useState<OpenSession>(() => openOne(engine));
  useEffect(() => {
    setSession(openOne(engine));
    const offs = [
      engine.on("reset", () => setSession(openOne(engine))),
      engine.on("shipped", ({ work }) =>
        setSession((now) => (now.work === work ? openOne(engine) : now)),
      ),
      engine.on("activity", ({ work, kind, label }) =>
        setSession((now) => {
          if (now.work !== work || now.steps.at(-1)?.label === label) return now;
          const id = (now.steps.at(-1)?.id ?? 0) + 1;
          const steps = [...now.steps, { id, label }].slice(-STEPS_SHOWN);
          return { work, steps, edits: kind === "edit" ? edit(now.edits, 4) : now.edits };
        }),
      ),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [engine]);
  return session;
}

function openOne(engine: DenEngine): OpenSession {
  const works = engine.state.works.filter((w) => w.state === "working");
  const work = works.find((w) => w.step === "implement") ?? works[0] ?? null;
  const did = work?.trail.flatMap((t) => (t.to !== null && DID[t.step]) || []) ?? [];
  return {
    work,
    steps: did.map((label, id) => ({ id, label })),
    edits: work?.step === "implement" || work?.step === "review" ? edit([], 13) : [],
  };
}

/** A few more changed lines, below the ones that are there. */
function edit(lines: OpenSession["edits"], count: number): OpenSession["edits"] {
  const from = (lines.at(-1)?.id ?? 0) + 1;
  const more = Array.from({ length: count }, (_, i) => {
    const id = from + i;
    const tone = id % 9 === 4 ? "cut" : id % 5 === 0 || id % 7 === 1 ? "same" : "add";
    return { id, width: 22 + ((id * 37) % 52), tone } as const;
  });
  return [...lines, ...more].slice(-LINES_SHOWN);
}
