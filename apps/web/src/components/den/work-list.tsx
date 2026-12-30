import { useSyncExternalStore } from "react";
import type { DenEngine } from "./model/engine";
import { describeWork } from "./model/work-words";

/** The work as plain sentences for screen readers: every world draws it, none reads it out. */
export function WorkList({ engine }: { engine: DenEngine }) {
  const text = useSyncExternalStore(engine.subscribe, () => linesOf(engine));
  const lines = text ? text.split("\n") : [];
  return (
    <section className="sr-only" aria-label="Work in progress">
      {lines.length === 0 ? (
        <p>Nothing is in progress.</p>
      ) : (
        <ul>
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One string, so it re-renders only when a sentence changed and not with every event. */
const linesOf = (engine: DenEngine) =>
  engine.state.works
    .filter((w) => w.state !== "done" && w.state !== "dropped")
    .map(describeWork)
    .join("\n");
