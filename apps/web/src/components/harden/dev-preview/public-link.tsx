import { HARDEN_PUBLIC_LINK_WARNING, type HardenPublicLinkState } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Globe } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useClient } from "@/lib/api";

/** The query of a session's public link state (the strip and the Dev Servers page share it). */
export const publicLinkKey = (sessionId: string) => ["harden", "public-link", sessionId] as const;

function ago(iso: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : new Date(iso).toLocaleString();
}

/** The link's countdown to its lifetime's end (the final review's I-D). */
export function linkEndsIn(iso: string, now: number): string {
  const minutes = Math.ceil((Date.parse(iso) - now) / 60_000);
  if (minutes <= 0) return "ends now";
  if (minutes < 60) return `ends in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `ends in ${hours} h${rest > 0 ? ` ${rest} min` : ""}`;
}

/** The time now, again every 15 seconds, so a countdown moves on by itself. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** "Public link · made … · ends in …", as the strip and the Dev Servers row show it. */
function LinkAge({ link }: { link: { createdAt: string; expiresAt: string } }) {
  const now = useNow();
  return (
    <span className="inline-flex items-center gap-1 text-foreground/80">
      <Globe className="size-3" />
      Public link · made {ago(link.createdAt, now)} ·{" "}
      <span data-testid="public-link-ends">{linkEndsIn(link.expiresAt, now)}</span>
    </span>
  );
}

/**
 * A Dev Servers row's public link (C9): shown only when the preview has one, with Revoke. The
 * list is one query for the whole page; nothing here can make a link.
 */
export function DevServerPublicLink({ sessionId }: { sessionId: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const list = useQuery({
    queryKey: ["harden", "public-links"],
    queryFn: () => client.hardenSandboxes.publicLinks(),
    refetchInterval: 15_000,
  });
  const revoke = useMutation({
    mutationFn: () => client.hardenSandboxes.revokePublicLink(sessionId),
    onSettled: () => {
      void queries.invalidateQueries({ queryKey: ["harden", "public-links"] });
      void queries.invalidateQueries({ queryKey: publicLinkKey(sessionId) });
    },
    onError: (error) =>
      toast.error("Couldn't confirm the link closed", {
        description: error instanceof Error ? error.message : String(error),
      }),
  });
  const link = list.data?.links.find((l) => l.sessionId === sessionId);
  if (!link) return null;
  return (
    <span className="inline-flex items-center gap-2" data-testid="dev-server-public-link">
      <LinkAge link={link} />
      <button
        type="button"
        className="underline underline-offset-2 hover:text-foreground"
        data-testid="dev-server-public-link-revoke"
        disabled={revoke.isPending}
        onClick={() => revoke.mutate()}
      >
        Revoke
      </button>
    </span>
  );
}

/**
 * A public link to a sandbox preview (phase C9): "Make a public link…" behind a dialog that says
 * what it means, the link shown once with Copy, then only "Revoke link" and when it was made. The
 * link is kept in this component's state while its dialog is open and nowhere else: not in the
 * query cache, the URL or storage. Shown only where the server says a link can be made or exists.
 */
export function DevPreviewPublicLink({ sessionId, status }: { sessionId: string; status: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const key = publicLinkKey(sessionId);
  const query = useQuery({
    // The preview's status is part of the key: a start or a stop asks again.
    queryKey: [...key, status],
    queryFn: () => client.hardenSandboxes.publicLinkState(sessionId),
  });
  const settle = (next: HardenPublicLinkState) => {
    queries.setQueryData([...key, status], next);
    void queries.invalidateQueries({ queryKey: ["harden", "public-links"] });
  };
  const make = useMutation({
    mutationFn: () => client.hardenSandboxes.makePublicLink(sessionId),
    onSuccess: (made) => {
      setAsking(false);
      setCopied(false);
      setShown(made.url);
      settle(made.state);
    },
    onError: (error) =>
      toast.error("Couldn't make a public link", {
        description: error instanceof Error ? error.message : String(error),
      }),
  });
  const revoke = useMutation({
    mutationFn: () => client.hardenSandboxes.revokePublicLink(sessionId),
    onSuccess: (next) => {
      settle(next);
      toast.success("Public link revoked");
    },
    onError: (error) => {
      void query.refetch();
      toast.error("Couldn't confirm the link closed", {
        description: error instanceof Error ? error.message : String(error),
      });
    },
  });
  const state = query.data;
  if (!state || (!state.link && !state.available)) return null;
  return (
    <>
      {state.link ? (
        <span className="inline-flex items-center gap-2" data-testid="public-link">
          <LinkAge link={state.link} />
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            data-testid="public-link-revoke"
            disabled={revoke.isPending}
            onClick={() => revoke.mutate()}
          >
            Revoke link
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
          data-testid="public-link-make"
          onClick={() => setAsking(true)}
        >
          <Globe className="size-3" />
          Make a public link…
        </button>
      )}
      <AlertDialog open={asking} onOpenChange={(open) => !open && setAsking(false)}>
        <AlertDialogContent data-testid="public-link-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Make a public link to this preview?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <ul className="list-disc space-y-1.5 pl-4 text-left">
                {HARDEN_PUBLIC_LINK_WARNING.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {state.maxMinutes !== null && (
            <p className="font-medium text-xs" data-testid="public-link-lifetime">
              This link is revoked after {state.maxMinutes} minutes at most (the backend's link
              lifetime, Settings › Sandboxes).
            </p>
          )}
          <p className="text-muted-foreground text-xs">
            The link is shown once. Afterwards you can revoke it here or on the Dev Servers page.
          </p>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="public-link-confirm-make"
              disabled={make.isPending}
              onClick={(event) => {
                event.preventDefault();
                make.mutate();
              }}
            >
              Make the link
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={shown !== null} onOpenChange={(open) => !open && setShown(null)}>
        <AlertDialogContent data-testid="public-link-shown">
          <AlertDialogHeader>
            <AlertDialogTitle>Your public link</AlertDialogTitle>
            <AlertDialogDescription>
              Copy it now: it isn't shown again. It works once, for the first browser that opens it,
              until its time is up, you revoke it, or the preview or sandbox stops.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex items-center gap-2">
            <code
              className="min-w-0 flex-1 select-all break-all rounded border bg-muted/40 px-2 py-1.5 font-mono text-xs"
              data-testid="public-link-url"
            >
              {shown}
            </code>
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-xs hover:bg-muted"
              data-testid="public-link-copy"
              onClick={async () => {
                if (!shown) return;
                try {
                  await navigator.clipboard.writeText(shown);
                  setCopied(true);
                } catch {
                  toast.error("Couldn't copy: select the link and copy it yourself");
                }
              }}
            >
              {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <AlertDialogFooter>
            <AlertDialogAction data-testid="public-link-done">Done</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
