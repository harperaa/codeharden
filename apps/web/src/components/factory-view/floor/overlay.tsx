import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import { agentCard, agentLabel } from "../scene/agent-card";
import type { SceneAgent } from "../scene/agents";
import { type BayCrate, bayCount, bayDescription } from "../scene/repair-bay";
import { figureStatus } from "./figure-look";
import { type LabelInput, LabelLayout, type LabelPlace } from "./label-layout";
import { BayLabel, FigureLabel, rankOf, toneOf } from "./labels";
import type { ScreenFigure, ScreenView } from "./stage";
import { tagOf } from "./tags";
import type { ActivityStore } from "./use-activity";

/**
 * The DOM layer over Floor mode's canvas (#476): for every agent on the floor its label and an
 * invisible button that keyboard users move between with the arrow keys (the canvas itself is
 * decorative). The stage places them after every frame it draws, through `sync`, without a React
 * render; they re-render only when the agents or their activity change. Labels let the pointer
 * through to the canvas, so dragging and zooming work over them; `labelAt` tells the stage which
 * figure's label was pointed at.
 */

export interface OverlayHandle {
  /** Places everything after the frame at time `t`. */
  sync: (figures: readonly ScreenFigure[], view: ScreenView, t: number) => void;
  /** The figure (or crate) whose label is under a point, if any. */
  labelAt: (x: number, y: number) => string | null;
}

/** Zoom steps, in CSS pixels per world unit: quiet labels appear, name the step, tell all. */
const ZOOM = { number: 34, step: 62, activity: 92 };
/** From here on the small signs in the scene (on the repair bay's crates) can be read. */
const SIGNS_READ = 84;

type LabelSize = "compact" | "tag" | "full";

interface FigureCalls {
  focus: (key: string) => void;
  blur: () => void;
  activate: (key: string) => void;
  node: (key: string, el: HTMLDivElement | null) => void;
}

const TARGET =
  "absolute top-0 left-0 w-[calc(var(--u)*0.55)] -translate-x-1/2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** The thin line from a figure's head up to its label. */
const Leader = () => (
  <span
    data-leader
    aria-hidden
    className="absolute bottom-0 left-0 w-px -translate-x-1/2 bg-foreground/35"
  />
);

/**
 * One figure's node: its button and label. It re-renders only when what it shows changes
 * (`sig`), not with every new scene: a busy floor gets a new scene on every session event.
 */
const FigureNode = memo(
  function FigureNode({
    agent,
    label,
    open,
    cardId,
    tabStop,
    live,
    store,
    on,
  }: {
    agent: SceneAgent;
    label: string;
    open: boolean;
    cardId: string;
    tabStop: boolean;
    live: boolean;
    store: ActivityStore;
    on: FigureCalls;
    sig: string;
  }) {
    const key = agent.key;
    return (
      <div
        ref={(el) => on.node(key, el)}
        className="absolute top-0 left-0"
        style={{ visibility: "hidden" }}
        data-figure={key}
        data-status={figureStatus(agent)}
      >
        <button
          type="button"
          tabIndex={tabStop ? 0 : -1}
          aria-label={label}
          aria-expanded={open}
          aria-controls={open ? cardId : undefined}
          className={TARGET}
          style={{ height: "var(--h)" }}
          onFocus={() => on.focus(key)}
          onBlur={on.blur}
          onClick={() => on.activate(key)}
          data-testid="factory-view-floor-figure"
        />
        <Leader />
        <FigureLabel agent={agent} store={store} live={live} pinned={open} />
      </div>
    );
  },
  (a, b) => a.sig === b.sig && a.store === b.store && a.cardId === b.cardId,
);

/** A label that tells its agent's activity is about this wide, in CSS pixels. */
const FULL_W = 190;

/** Whether such a label over `f` would leave the heads of the figures beside it in view. */
function roomToTell(f: ScreenFigure, figures: readonly ScreenFigure[], u: number): boolean {
  return !figures.some((o) => {
    const dx = o.head.x - f.head.x;
    const dy = o.head.y - f.head.y;
    return o !== f && o.status && dx > -0.2 * u && dx < FULL_W && dy > -36 - 0.5 * u && dy < 0;
  });
}

/** The label and line of a figure's node. */
const partsOf = (node: HTMLElement) => ({
  label: node.querySelector<HTMLElement>("[data-label]"),
  leader: node.querySelector<HTMLElement>("[data-leader]"),
});

export function FigureLayer({
  ref,
  agents,
  live,
  store,
  now,
  still,
  hovered,
  focusKey,
  cardId,
  card,
  crates,
  onFocusFigure,
  onBlurFigure,
  onActivate,
}: {
  ref: Ref<OverlayHandle>;
  agents: readonly SceneAgent[];
  /** Sessions live enough to have an activity. */
  live: ReadonlySet<string>;
  store: ActivityStore;
  now: number;
  /** Nothing animates (reduced motion, a stopped factory): labels jump to their places. */
  still: boolean;
  /** The agent or crate whose card is open. */
  hovered: string | null;
  /** The agent whose button is the group's Tab stop. */
  focusKey: string | null;
  cardId: string;
  /** The open card, placed over its figure. */
  card: ReactNode;
  /** The repair bay's crates: focusable too, after the crew. */
  crates: readonly BayCrate[];
  /** Keyboard focus reached a figure or crate (its key; a crate's is `bay:<kind>`). */
  onFocusFigure: (key: string) => void;
  onBlurFigure: () => void;
  /** Click or Enter on a figure or crate. */
  onActivate: (key: string) => void;
}) {
  const crateKeys = crates.map((c) => `bay:${c.kind}`);
  const keys = [...agents.map((a) => a.key), ...crateKeys];
  // One label speaks for the whole bay, over its middle crate.
  const bayKey = crateKeys[Math.floor(crateKeys.length / 2)] ?? null;
  const root = useRef<HTMLDivElement>(null);
  const cardBox = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const last = useRef<{ figures: readonly ScreenFigure[]; view: ScreenView; t: number } | null>(
    null,
  );
  const layout = useRef(new LabelLayout()).current;
  /** Labels' sizes, measured when they change rather than read while placing. */
  const sizes = useRef(new WeakMap<Element, { w: number; h: number }>()).current;
  const sizer = useRef<ResizeObserver | null>(null);
  /** What each node was last given, so a frame only writes what changed (no layout thrash). */
  const placed = useRef(new Map<string, string>());
  const props = useRef({ hovered, still, agents, bayKey });
  props.current = { hovered, still, agents, bayKey };

  const write = (key: string, state: string, set: () => void) => {
    if (placed.current.get(key) === state) return;
    placed.current.set(key, state);
    set();
  };

  /** Every label's size, importance and figure this frame. */
  const labelInputs = (figures: readonly ScreenFigure[], u: number): LabelInput[] => {
    const { hovered: open, agents: crew, bayKey: bay } = props.current;
    const byKey = new Map(crew.map((a) => [a.key, a]));
    const out: LabelInput[] = [];
    for (const f of figures) {
      const node = nodes.current.get(f.key);
      const label = node && partsOf(node).label;
      if (!label) continue;
      const agent = byKey.get(f.key);
      const isOpen = open === f.key;
      const always = agent ? toneOf(agent) === "needs-you" : false;
      const loud = always || isOpen || (agent ? toneOf(agent) === "failed" : true);
      const size: LabelSize =
        isOpen || (u >= ZOOM.activity && roomToTell(f, figures, u))
          ? "full"
          : u >= ZOOM.step
            ? "tag"
            : "compact";
      write(`${f.key}:size`, size, () => {
        label.dataset.size = size;
      });
      // The PM's booth has its name on the wall behind it, so from afar that is enough.
      const from = agent?.role === "pm" ? SIGNS_READ : ZOOM.number;
      const wanted = agent ? loud || u >= from : f.key === bay && u < SIGNS_READ;
      const at = wanted ? sizes.get(label) : undefined;
      out.push({
        key: f.key,
        x: Math.round(f.head.x),
        y: Math.round(f.head.y),
        footY: f.foot.y,
        inView: f.head.inView,
        w: at?.w ?? 0,
        h: at?.h ?? 0,
        rank: agent ? rankOf(agent, isOpen) : 3.5,
        always,
      });
    }
    return out;
  };

  const placeLabel = (key: string, node: HTMLElement, at: LabelPlace | undefined, rank: number) => {
    const dx = Math.round(at?.dx ?? 0);
    const dy = Math.round(at?.dy ?? 0);
    const turn = at?.toward == null ? "" : at.toward.toFixed(1);
    const shown = at?.shown ?? false;
    write(`${key}:label`, `${dx},${dy},${turn},${shown},${rank}`, () => {
      const { label, leader } = partsOf(node);
      if (!label) return;
      node.style.zIndex = String(Math.round(rank * 2));
      label.dataset.shown = String(shown);
      label.dataset.edge = String(turn !== "");
      if (turn) label.style.setProperty("--toward", `${turn}rad`);
      label.style.transform = `translate(${dx}px, ${dy}px)`;
      if (!leader) return;
      const reach = -dy - (sizes.get(label)?.h ?? 0);
      leader.style.visibility = shown && !turn && reach > 0 ? "" : "hidden";
      leader.style.height = `${Math.max(0, reach)}px`;
    });
  };

  const apply = (t: number, snap: boolean) => {
    const el = root.current;
    const frame = last.current;
    if (!el || !frame) return;
    const { view, figures } = frame;
    write("--u", String(view.u), () => el.style.setProperty("--u", `${view.u}px`));
    const inputs = labelInputs(figures, view.u);
    const places = layout.place(inputs, view, t, snap || props.current.still);
    const ranks = new Map(inputs.map((l) => [l.key, l.rank]));
    const seen = new Set<string>();
    for (const f of figures) {
      const node = nodes.current.get(f.key);
      if (!node) continue;
      seen.add(f.key);
      // Whole pixels: sub-pixel drift (breathing) needs no new layout.
      const x = Math.round(f.head.x);
      const y = Math.round(f.head.y);
      const h = Math.max(12, Math.round(f.foot.y - f.head.y));
      write(f.key, `${x},${y},${h}`, () => {
        node.style.visibility = "";
        node.style.transform = `translate(${x}px, ${y}px)`;
        node.style.setProperty("--h", `${h}px`);
      });
      placeLabel(f.key, node, places.get(f.key), ranks.get(f.key) ?? 0);
    }
    for (const [key, node] of nodes.current)
      if (!seen.has(key)) write(key, "hidden", () => (node.style.visibility = "hidden"));
    placeCard(frame);
  };

  const placeCard = ({ figures, view }: { figures: readonly ScreenFigure[]; view: ScreenView }) => {
    const box = cardBox.current;
    const target = figures.find((f) => f.key === props.current.hovered);
    if (!box || !target) return;
    // Above the figure and its label when there's room, else below it; kept inside the canvas.
    const above = target.head.y > 300;
    const min = view.left + 152;
    const x = Math.min(Math.max(target.head.x, min), Math.max(min, view.width - view.right - 152));
    const y = above ? target.head.y - 38 : target.foot.y + 10;
    box.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, ${above ? "-100%" : "0"})`;
  };

  useImperativeHandle(ref, () => ({
    sync: (figures, view, t) => {
      last.current = { figures, view, t };
      apply(t, false);
    },
    labelAt: (x, y) => layout.at(x, y),
  }));

  const applyRef = useRef(apply);
  applyRef.current = apply;
  // Newly rendered nodes take their places at once, and again when a label's size changes.
  useLayoutEffect(() => {
    placed.current.clear();
    applyRef.current(last.current?.t ?? 0, false);
  });
  const observer = () => {
    sizer.current ??= new ResizeObserver((entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        sizes.set(el, { w: el.offsetWidth, h: el.offsetHeight });
      }
      applyRef.current(last.current?.t ?? 0, true);
    });
    return sizer.current;
  };
  useLayoutEffect(() => () => sizer.current?.disconnect(), []);

  // Callbacks that keep their identity across renders, so unchanged figures don't re-render.
  const calls = useRef({ onFocusFigure, onBlurFigure, onActivate });
  calls.current = { onFocusFigure, onBlurFigure, onActivate };
  const stable = useRef<FigureCalls>({
    focus: (key) => calls.current.onFocusFigure(key),
    blur: () => calls.current.onBlurFigure(),
    activate: (key) => calls.current.onActivate(key),
    node: (key, el) => {
      // A re-render hands over the same element (null first): its label keeps its size, so it
      // doesn't blink. One that is really gone is let go a moment later.
      const was = nodes.current.get(key);
      if (el) nodes.current.set(key, el);
      else nodes.current.delete(key);
      if (was && was !== el)
        queueMicrotask(() => {
          const old = partsOf(was).label;
          if (old && nodes.current.get(key) !== was) sizer.current?.unobserve(old);
        });
      const label = el && partsOf(el).label;
      if (label && !sizes.has(label)) observer().observe(label);
    },
  }).current;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    const edge = e.key === "Home" ? 0 : e.key === "End" ? keys.length - 1 : null;
    if (!step && edge === null) return;
    e.preventDefault();
    const at = keys.indexOf(focusKey ?? "");
    const next = edge ?? (at < 0 ? 0 : (at + step + keys.length) % Math.max(1, keys.length));
    const key = keys[next];
    if (key) nodes.current.get(key)?.querySelector("button")?.focus();
  };

  return (
    <div
      ref={root}
      className="pointer-events-none absolute inset-0 overflow-hidden"
      data-testid="factory-view-floor-overlay"
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a group of figures with roving focus. */}
      <div role="group" aria-label="Crew on the floor" onKeyDown={onKeyDown}>
        {agents.map((agent) => {
          const label = agentLabel(agentCard(agent, now));
          const isOpen = hovered === agent.key;
          const tag = tagOf(agent);
          const isLive = Boolean(agent.sessionId && live.has(agent.sessionId));
          return (
            <FigureNode
              key={agent.key}
              agent={agent}
              label={label}
              open={isOpen}
              cardId={cardId}
              tabStop={agent.key === focusKey}
              live={isLive}
              store={store}
              on={stable}
              sig={JSON.stringify([
                label,
                agent.status,
                toneOf(agent),
                isOpen,
                agent.key === focusKey,
                isLive,
                tag.text,
                tag.glyph,
                agent.providerId,
                agent.sessionId,
              ])}
            />
          );
        })}
        {crates.map((crate) => {
          const key = `bay:${crate.kind}`;
          const n = crate.entries.length;
          const isOpen = hovered === key;
          return (
            <div
              key={key}
              ref={(el) => stable.node(key, el)}
              className="absolute top-0 left-0"
              style={{ visibility: "hidden" }}
            >
              <button
                type="button"
                tabIndex={key === focusKey ? 0 : -1}
                aria-label={`Repair bay, ${crate.title}: ${n} ${n === 1 ? "item" : "items"}`}
                aria-description={bayDescription(crate)}
                aria-expanded={isOpen}
                aria-controls={isOpen ? cardId : undefined}
                className={TARGET}
                style={{ height: "var(--h)" }}
                onFocus={() => onFocusFigure(key)}
                onBlur={onBlurFigure}
                onClick={() => onActivate(key)}
                data-testid="factory-view-floor-crate"
              />
              {key === bayKey && (
                <>
                  <Leader />
                  <BayLabel count={bayCount(crates)} />
                </>
              )}
            </div>
          );
        })}
      </div>
      {card && (
        <div ref={cardBox} className="pointer-events-auto absolute top-0 left-0 z-20">
          {card}
        </div>
      )}
    </div>
  );
}
