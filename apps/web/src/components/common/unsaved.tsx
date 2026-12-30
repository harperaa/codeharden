import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useHasUnsaved } from "@/stores/unsaved";

/** Marks something in a list that has unsaved changes (`useUnsaved`'s key). */
export function UnsavedMark({ of, className }: { of: string; className?: string }) {
  if (!useHasUnsaved(of)) return null;
  return (
    <span
      role="img"
      aria-label="Unsaved changes"
      title="Unsaved changes"
      className={cn("size-1.5 shrink-0 rounded-full bg-status-waiting", className)}
    />
  );
}

/** Says, before anything is saved, that what you are editing was changed by someone else too. */
export function OutdatedNote({
  what,
  onDiscard,
  className,
}: {
  /** "This file", "These settings". */
  what: string;
  onDiscard: () => void;
  className?: string;
}) {
  return (
    <div
      role="status"
      data-testid="outdated-note"
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1 bg-status-waiting/[0.08] px-4 py-2 text-xs",
        className,
      )}
    >
      <TriangleAlert className="size-3.5 shrink-0 text-status-waiting" aria-hidden />
      <span className="min-w-0 flex-1 basis-60">
        {what} changed while you were editing. Your text is kept; saving it replaces that change.
      </span>
      <Button size="xs" variant="ghost" onClick={onDiscard}>
        Discard mine
      </Button>
    </div>
  );
}
