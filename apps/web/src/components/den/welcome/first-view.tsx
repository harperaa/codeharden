import type { HomeView } from "@codeden/contracts";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { usePrefersReducedMotion } from "@/lib/motion";
import { useViewport } from "@/lib/viewport";
import { createDemoEngine, type DemoEngine } from "../demo/engine";
import { AppMiniature } from "./app-miniature";
import { DenPicture } from "./den-picture";
import type { PictureSize } from "./scaled";
import { prepareDen, stepInto } from "./step-into";

/** Laid out like a small window; on phones a smaller one, so the words in it stay readable. */
const WINDOW: PictureSize = { width: 1120, height: 700 };
const SMALL: PictureSize = { width: 720, height: 450 };

/**
 * The last question of setup (§14): which view opens first. Two living pictures of one and the
 * same example, so what differs between them is the view and nothing else.
 */
export function FirstView({ onChoose }: { onChoose: (home: HomeView) => void }) {
  const { phone } = useViewport();
  const reduced = usePrefersReducedMotion();
  const size = phone ? SMALL : WINDOW;
  const engine = useExample();
  const router = useRouter();
  const [chosen, setChosen] = useState<HomeView | null>(null);
  const choose = (home: HomeView) => async (picture: HTMLElement | null) => {
    if (chosen) return;
    setChosen(home);
    if (home === "den") prepareDen(router);
    await stepInto(picture, reduced);
    onChoose(home);
  };
  return (
    <div data-testid="first-view">
      {/* Side by side, the pictures give way so both buttons show without scrolling: `--around` is
          what stands above and below them in setup, which is less in a short window. */}
      <div className="grid gap-10 [--around:29.5rem] md:grid-cols-2 md:gap-6 [@media(max-height:44rem)]:[--around:21.5rem]">
        <View
          name="The full app"
          line="For when you like to steer: every session, diff and terminal within reach."
          action="Start in the full app"
          disabled={chosen !== null}
          onChoose={choose("full")}
        >
          {engine && <AppMiniature engine={engine} size={size} className="size-full" />}
        </View>
        <View
          name="The Den"
          line="For when you'd rather hand it over: you talk to your project's manager, and its factory does the work."
          action="Start in the Den"
          disabled={chosen !== null}
          onChoose={choose("den")}
        >
          {engine && <DenPicture engine={engine} size={size} className="size-full" />}
        </View>
      </div>
      <p className="mt-10 text-center text-[13px] text-balance text-muted-foreground">
        Both pictures show the same example, live. Change this whenever you like, in Settings under
        General.
      </p>
    </div>
  );
}

/** One way to work: its picture, who it suits, and the button that starts there. */
function View({
  name,
  line,
  action,
  disabled,
  onChoose,
  children,
}: {
  name: string;
  line: string;
  action: string;
  disabled: boolean;
  onChoose: (picture: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const picture = useRef<HTMLDivElement>(null);
  return (
    <section className="group relative flex flex-col text-center" aria-label={name}>
      <div className="mx-auto aspect-[16/10] w-full md:max-w-[max(14rem,calc((100dvh-var(--around))*1.6))]">
        <div
          ref={picture}
          className="size-full overflow-hidden rounded-xl border border-border bg-muted/40 transition-[border-color,box-shadow] duration-300 group-hover:border-foreground/25 group-hover:shadow-lg group-has-focus-visible:border-foreground/25"
        >
          {children}
        </div>
      </div>
      <h2 className="mt-5 text-base [@media(max-height:44rem)]:mt-3 font-semibold tracking-tight">
        {name}
      </h2>
      <p className="mx-auto mt-1 max-w-xs flex-1 text-sm [@media(max-height:44rem)]:max-w-sm leading-relaxed text-balance text-muted-foreground">
        {line}
      </p>
      {/* The whole picture is its button too. */}
      <Button
        variant="outline"
        size="lg"
        className="mx-auto mt-4 px-4 [@media(max-height:44rem)]:mt-3 after:absolute after:inset-0"
        disabled={disabled}
        onClick={() => onChoose(picture.current)}
      >
        {action}
      </Button>
    </section>
  );
}

/** One example day behind both pictures, for as long as they are on the page. */
function useExample(): DemoEngine | null {
  const [engine, setEngine] = useState<DemoEngine | null>(null);
  useEffect(() => {
    const made = createDemoEngine({ scene: "busy" });
    setEngine(made);
    return () => made.destroy();
  }, []);
  return engine;
}
