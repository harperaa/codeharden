import { isFactoryMode } from "@codeden/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { usePrefersReducedMotion } from "@/lib/motion";
import { useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useViewport } from "@/lib/viewport";
import { createDemoEngine, type DemoEngine } from "../demo/engine";
import { startTutorial } from "../tutorial/start";
import { hasWebgl } from "../worlds/registry";
import { DenPicture } from "./den-picture";
import type { PictureSize } from "./scaled";
import { prepareDen, stepInto } from "./step-into";

const WIDE: PictureSize = { width: 1120, height: 448 };
const TALL: PictureSize = { width: 480, height: 640 };

/**
 * The one-time invitation to the Den, on Home (§13): a window into it, with the words where the
 * Den's own conversation would be. It opens on their factory after a short example; people
 * without one are shown the example, or build a small app for real.
 */
export function Invitation({
  onAnswered,
  onDismiss,
}: {
  /** Answered in any way: never ask again. `introduced`: what comes next explains the Den. */
  onAnswered: (how?: { introduced: boolean }) => void;
  onDismiss: () => void;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const { phone } = useViewport();
  const reduced = usePrefersReducedMotion();
  const factories = useSnapshotData(
    (s) => s.projects.filter((p) => isFactoryMode(p.autonomyMode)),
    [],
  );
  const [going, setGoing] = useState(false);
  const picture = useRef<HTMLDivElement>(null);
  const engine = useQuietExample(factories.every((p) => p.autonomyMode !== "dark_factory"));

  // Scrolled out of sight, it stands still.
  useEffect(() => {
    if (!engine || !picture.current) return;
    const watch = new IntersectionObserver(([seen]) =>
      seen?.isIntersecting ? engine.play() : engine.pause(),
    );
    watch.observe(picture.current);
    return () => watch.disconnect();
  }, [engine]);

  const [first] = factories;
  const open = async (what: "den" | "tutorial") => {
    setGoing(true);
    onAnswered({ introduced: what === "tutorial" });
    if (what === "tutorial") startTutorial();
    prepareDen(router);
    await stepInto(picture.current, reduced);
    void navigate({ to: "/den" });
  };
  const notNow = () => {
    onAnswered();
    onDismiss();
  };

  return (
    <section
      aria-labelledby="den-invitation"
      className="relative mx-auto w-full max-w-[46rem] px-3 sm:px-6"
      data-testid="den-invitation"
    >
      <div className="relative h-[25rem] sm:h-[17.5rem]">
        <div
          ref={picture}
          className="absolute inset-0 overflow-hidden rounded-2xl border border-border bg-[#e9ebee] dark:bg-[#07080b]"
        >
          {engine && hasWebgl() && (
            <DenPicture
              engine={engine}
              size={phone ? TALL : WIDE}
              className="size-full [&_.talk]:invisible"
            />
          )}
        </div>
        <div
          className="relative flex h-full flex-col justify-end p-6 transition-opacity duration-200 data-going:opacity-0 sm:p-8"
          data-going={going || undefined}
        >
          <h2 id="den-invitation" className="text-xl font-semibold tracking-tight">
            Meet the Den
          </h2>
          <p className="mt-1.5 max-w-[19rem] text-[15px] leading-relaxed text-foreground/85">
            {!first
              ? "Say what you want in one conversation, and watch a factory plan, build and check it."
              : factories.length === 1
                ? `${first.name} around one conversation: you talk, and you see the work happen. A short example shows you how.`
                : "Your factories around one conversation: you talk, and you see the work happen. A short example shows you how."}
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button size="lg" className="px-4" disabled={going} onClick={() => void open("den")}>
              {first ? "Open the Den" : "See an example"}
            </Button>
            {!first && (
              <Button
                size="lg"
                variant="outline"
                className="px-4"
                disabled={going}
                onClick={() => void open("tutorial")}
              >
                Build a small app
              </Button>
            )}
            <Button
              size="lg"
              variant="ghost"
              className={cn("px-3", !first && "max-sm:-ml-3")}
              onClick={notNow}
            >
              Not now
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}

/** The example at work with nobody talking to it: the picture's words are the invitation's. */
function useQuietExample(software: boolean): DemoEngine | null {
  const [engine, setEngine] = useState<DemoEngine | null>(null);
  useEffect(() => {
    const made = createDemoEngine({
      scene: "busy",
      factory: software ? "software" : "dark",
      calm: true,
    });
    made.takeOver();
    setEngine(made);
    return () => made.destroy();
  }, [software]);
  return engine;
}
