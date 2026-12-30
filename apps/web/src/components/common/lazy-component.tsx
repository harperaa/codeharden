import { Loader2, RefreshCw } from "lucide-react";
import {
  Component,
  type ComponentType,
  type LazyExoticComponent,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useEffectEvent,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { isChunkLoadError } from "@/lib/chunk-error";
import { loadAgain } from "@/lib/load-part";
import { isServerThere, untilServerThere } from "@/lib/server-there";

/**
 * A component whose code loads from its own chunk the first time it renders, so a heavy library
 * that only some panels need stays out of the entry chunk every first load downloads (see
 * `apps/web/README.md`). `fallback` holds its place until the chunk arrives: size it like the
 * component so nothing jumps. A chunk that can't be fetched because the server is gone is fetched
 * again once it is back; any other shows a reload prompt. Opening the part again tries again.
 */
export function lazyComponent<P extends object>(
  load: () => Promise<ComponentType<P>>,
  fallback: ReactNode = <PanelLoading />,
): ComponentType<P> {
  const ask = loadAgain(load);
  // Shared by every place it is on, and replaced as soon as it failed, whether or not it is still
  // on screen: `lazy` keeps a failure for good. Whoever shows the failure keeps showing it.
  const make = (): LazyExoticComponent<ComponentType<P>> => {
    const made = lazy(async () => {
      try {
        return { default: await ask() };
      } catch (error) {
        if (latest === made) latest = make();
        throw error;
      }
    });
    return made;
  };
  let latest = make();
  // biome-ignore lint/correctness/noComponentHookFactories: called once per part at module level, like `lazy`, so its identity is stable.
  return function LazyComponent(props: P) {
    const [{ Lazy, attempt }, setTry] = useState({ Lazy: latest, attempt: 0 });
    const retry = () => setTry({ Lazy: latest, attempt: attempt + 1 });
    return (
      <ChunkErrorBoundary key={attempt} onRetry={retry}>
        <Suspense fallback={fallback}>
          <Lazy {...props} />
        </Suspense>
      </ChunkErrorBoundary>
    );
  };
}

/** A spinner in the middle of the area a panel fills, while its code loads. */
export function PanelLoading() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex h-full min-h-0 items-center justify-center text-muted-foreground"
    >
      <Loader2 className="size-4 animate-spin" />
    </div>
  );
}

/**
 * Shows what went wrong in place of `children` when their code can't be fetched. Any other error
 * is a bug in that code and goes on to the boundaries above, as it would without this one.
 */
export class ChunkErrorBoundary extends Component<
  { children: ReactNode; onRetry: () => void },
  { failed: boolean; error: unknown }
> {
  override state: { failed: boolean; error: unknown } = { failed: false, error: undefined };

  static getDerivedStateFromError(error: unknown): { failed: boolean; error: unknown } {
    return { failed: true, error };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    if (!isChunkLoadError(this.state.error)) throw this.state.error;
    return <ReloadPrompt onBack={this.props.onRetry} />;
  }
}

const messageClass =
  "flex h-full min-h-0 flex-col items-center justify-center gap-2 p-4 text-center text-xs text-muted-foreground";

/** In place of a part whose code can't load while the server is gone. */
export function WaitingForServer() {
  return (
    <div role="alert" className={messageClass}>
      <p>CodeDen can't be reached right now. This opens by itself once it's back.</p>
    </div>
  );
}

/**
 * In place of a part or page whose code didn't load. Usually CodeDen was updated, and reloading
 * gets the new code; while the server is gone that can't work, so this waits and calls `onBack`.
 */
export function ReloadPrompt({ onBack }: { onBack?: () => void }) {
  const [why, setWhy] = useState<"unknown" | "gone" | "updated">("unknown");
  const back = useEffectEvent(onBack ?? (() => window.location.reload()));
  useEffect(() => {
    const over = new AbortController();
    const find = async () => {
      const isThere = await isServerThere();
      if (over.signal.aborted) return;
      setWhy(isThere ? "updated" : "gone");
      if (isThere) return;
      await untilServerThere(over.signal);
      back();
    };
    find().catch((error: unknown) => {
      if (!over.signal.aborted) throw error;
    });
    return () => over.abort();
  }, []);
  if (why === "unknown") return <PanelLoading />;
  if (why === "gone") return <WaitingForServer />;
  return (
    <div role="alert" className={messageClass}>
      <p>This part of CodeDen didn't load. CodeDen may have been updated since you opened it.</p>
      <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
        <RefreshCw /> Reload
      </Button>
    </div>
  );
}
