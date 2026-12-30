import { HARDEN_PRODUCT_NAME } from "@codeden/contracts";
import { ArrowDownToLine, Check, Loader2, RotateCw, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { WhatsNewDialog } from "@/components/harden/whats-new/whats-new-dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  type BannerView,
  bannerView,
  canUpdate,
  useHandover,
  useHandoverStore,
  useUpdateActions,
  useUpdates,
} from "@/lib/updates";

/** How long it says that the update worked. */
const DONE_MS = 10_000;

const LOOKS: Record<BannerView["kind"], { icon: ReactNode; label: (version: string) => string }> = {
  available: { icon: <ArrowDownToLine />, label: () => "Update" },
  installing: { icon: <Loader2 className="animate-spin" />, label: (v) => `Getting ${v}` },
  handover: { icon: <Loader2 className="animate-spin" />, label: () => "Restarting" },
  installed: { icon: <RotateCw />, label: () => "Restart to update" },
  failed: { icon: <TriangleAlert className="text-status-failed" />, label: () => "Update failed" },
  timeout: {
    icon: <TriangleAlert className="text-status-failed" />,
    label: () => `Restart ${HARDEN_PRODUCT_NAME}`,
  },
  updated: { icon: <Check className="text-status-done" />, label: (v) => `Updated to ${v}` },
};

/**
 * That there is a new version of CodeDen, small and in the corner, and all there is to do about it
 * right behind it: the same update as the full app's banner (§16). Without news there is nothing.
 */
export function DenUpdate() {
  const { data } = useUpdates();
  const { install, restart } = useUpdateActions();
  const phase = useHandoverStore((s) => s.phase);
  const target = useHandoverStore((s) => s.target);
  const [isOpen, setOpen] = useState(false);
  const [hasNotes, setNotes] = useState(false);
  const [isOver, setOver] = useState(false);
  useHandover(data);
  const available: BannerView | null =
    data?.updateAvailable && data.latest
      ? { kind: "available", version: data.latest, key: `available:${data.latest}` }
      : null;
  // It takes so little room that "Later" in the full app doesn't take it away.
  const view = data ? (bannerView(data, phase, target) ?? available) : null;
  const isDone = view?.kind === "updated";
  useEffect(() => {
    if (!isDone) return;
    const timer = setTimeout(() => setOver(true), DONE_MS);
    return () => clearTimeout(timer);
  }, [isDone]);
  if (!data || !view || (isDone && isOver)) return null;

  const { kind, version } = view;
  const { icon, label } = LOOKS[kind];
  const trouble = install.error ?? restart.error;
  const canInstall = canUpdate(data) && (kind === "available" || kind === "failed");
  const canRestart = kind === "installed" && data.canRestart;
  const update = () => install.mutate();
  return (
    <>
      <Popover open={isOpen} onOpenChange={setOpen}>
        <PopoverTrigger
          className="absolute top-1.5 right-4 z-10 flex min-h-10 animate-in cursor-pointer items-center gap-1.5 rounded-md px-2 text-[13px] text-foreground/80 underline-offset-4 duration-700 [text-shadow:0_0_12px_var(--background),0_0_4px_var(--background)] fade-in hover:text-foreground hover:underline motion-reduce:animate-none max-md:bg-background/80 [&_svg]:size-3.5 [&_svg]:shrink-0"
          data-testid="den-update"
          data-kind={kind}
        >
          {icon}
          <span role="status">{label(version)}</span>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="w-80 gap-0 rounded-2xl p-5 shadow-2xl"
        >
          <p className="text-[15px] font-semibold">
            {kind === "available" ? `${HARDEN_PRODUCT_NAME} ${version} is here` : label(version)}
          </p>
          <p className="mt-1.5 leading-relaxed wrap-anywhere text-muted-foreground">
            {wordsFor(view, data)}
          </p>
          {trouble && (
            <p role="alert" className="mt-2 text-destructive">
              {trouble.message}
            </p>
          )}
          {(canInstall || canRestart || kind === "available") && (
            <div className="mt-4 flex items-center gap-2">
              {canInstall && (
                <Button className="h-10 px-4" onClick={update} disabled={install.isPending}>
                  {kind === "failed" ? "Try again" : "Update now"}
                </Button>
              )}
              {canRestart && (
                <Button
                  className="h-10 px-4"
                  onClick={() => restart.mutate()}
                  disabled={restart.isPending}
                >
                  Restart now
                </Button>
              )}
              {kind === "available" && (
                <Button
                  variant="ghost"
                  className="h-10 px-4"
                  onClick={() => {
                    setOpen(false);
                    setNotes(true);
                  }}
                >
                  What's new
                </Button>
              )}
            </div>
          )}
        </PopoverContent>
      </Popover>
      <WhatsNewDialog
        version={version}
        open={hasNotes}
        onOpenChange={setNotes}
        onUpdate={canInstall ? update : undefined}
      />
    </>
  );
}

type Status = NonNullable<ReturnType<typeof useUpdates>["data"]>;

function wordsFor({ kind }: BannerView, data: Status): string {
  switch (kind) {
    case "available":
      return data.source === "source"
        ? "You're running from source: pull and rebuild to update."
        : `You have ${data.current}. It takes a moment and restarts ${HARDEN_PRODUCT_NAME}. Your agents carry on where they left off.`;
    case "installing":
      return (
        data.progress ??
        `It's being downloaded. ${HARDEN_PRODUCT_NAME} restarts by itself when it's ready.`
      );
    case "handover":
      return "This page comes back by itself in a moment.";
    case "installed":
      return data.canRestart
        ? `It's ready, and starts the next time you open ${HARDEN_PRODUCT_NAME}.`
        : `It's ready. Restart ${HARDEN_PRODUCT_NAME} to finish: ${data.restartCommand}`;
    case "failed":
      return data.installError ?? "Something went wrong.";
    case "timeout":
      return `The update is installed. Restart ${HARDEN_PRODUCT_NAME} to finish: ${data.restartCommand}`;
    case "updated":
      return "Your agents carry on where they left off.";
  }
}
