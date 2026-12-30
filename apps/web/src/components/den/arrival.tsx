import { useEffect, useEffectEvent, useState } from "react";
import "./arrival.css";

/** When the ground covers the picture, so the world changes unseen; and when it is over. */
const COVERED_MS = 280;
const OVER_MS = 1_700;

interface Place {
  /** Changes with every arrival, also at the same place. */
  id: number;
  name: string;
  line: string;
}

/**
 * Going from one factory to another. `go` covers the picture, runs `change` behind it, and lets the
 * new picture come up with its name. What is typed meanwhile isn't touched.
 */
export function useArrival(): {
  place: Place | null;
  go: (to: Omit<Place, "id">, change: () => void) => void;
} {
  const [place, setPlace] = useState<Place | null>(null);
  const [change, setChange] = useState<(() => void) | null>(null);
  const run = useEffectEvent(() => change?.());
  const id = place?.id ?? null;
  useEffect(() => {
    if (id === null) return;
    const covered = setTimeout(run, COVERED_MS);
    const over = setTimeout(() => setPlace(null), OVER_MS);
    return () => {
      clearTimeout(covered);
      clearTimeout(over);
    };
  }, [id]);
  return {
    place,
    go(to, next) {
      setChange(() => next);
      setPlace({ ...to, id: Date.now() });
    },
  };
}

export function Arrival({ place, reduced }: { place: Place | null; reduced: boolean }) {
  return (
    <>
      <p role="status" className="sr-only">
        {place ? `Showing ${place.name}` : ""}
      </p>
      {place && (
        <div
          key={place.id}
          aria-hidden
          className="den-arrival"
          data-motion={reduced ? "reduced" : "full"}
        >
          <div className="den-arrival-ground" />
          <div className="den-arrival-name">{place.name}</div>
          <div className="den-arrival-line">{place.line}</div>
        </div>
      )}
    </>
  );
}
