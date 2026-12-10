import { HARDEN_PRODUCT_NAME } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Markdown } from "@/components/thread/markdown";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";
import { HardenReleaseListView } from "./release-list";

/**
 * "What's new" for an offered update: the notes of every release since the running one, newest
 * first, all of them open in one scrolling list (`ReleaseNotes.releases`, read from the
 * changelog). When the server could not build that list, the offered version's notes alone, as
 * before (GitHub Release body or changelog section), and else a link to the release page.
 */
export function WhatsNewDialog({
  version,
  open,
  onOpenChange,
  onUpdate,
}: {
  version: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Shown as "Update now" when the running copy can update itself. */
  onUpdate?: () => void;
}) {
  const client = useClient();
  const notes = useQuery({
    queryKey: ["update-notes", version],
    queryFn: () => client.updates.notes(version),
    enabled: open,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const list = notes.data?.releases ?? null;
  const several = list !== null && list.entries.length + list.more > 1;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl" data-testid="whats-new">
        <DialogHeader>
          <DialogTitle>
            What's new in {HARDEN_PRODUCT_NAME} {version}
          </DialogTitle>
          <DialogDescription>
            Release notes from the {HARDEN_PRODUCT_NAME} repository.
            {several &&
              (list.since
                ? ` Every release after ${list.since}, the version you run, newest first.`
                : " Every release up to this one, newest first.")}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto text-sm">
          {notes.isPending ? (
            <p className="text-muted-foreground">Loading the release notes...</p>
          ) : list ? (
            <HardenReleaseListView list={list} />
          ) : notes.data?.body ? (
            <Markdown>{notes.data.body}</Markdown>
          ) : (
            <p className="text-muted-foreground">
              The release notes couldn't be loaded. Read them on the release page.
            </p>
          )}
        </div>
        <DialogFooter>
          {list ? (
            <Button variant="ghost" size="sm" asChild>
              <a href={list.changelogUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink /> Full changelog
              </a>
            </Button>
          ) : (
            notes.data?.url && (
              <Button variant="ghost" size="sm" asChild>
                <a href={notes.data.url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink /> Release page
                </a>
              </Button>
            )
          )}
          {onUpdate && (
            <Button
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onUpdate();
              }}
            >
              Update now
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
