import type { HardenProviderSignIn, HardenSignInOptionView } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { TerminalView } from "@/components/on-demand";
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
import { CredentialDialog } from "./credential-row";

/** The sign-in section's query. */
export const signInKey = ["harden-sandboxes", "sign-in"] as const;

const ON_THIS_COMPUTER = "Sign-in for sandboxes is set on the computer running the app";

/** "Stored 3 days ago · expires in 11 months" and the reminder a month before. */
function storedText(option: HardenSignInOptionView): string {
  if (!option.set) return "Not stored.";
  const parts = ["Stored in the keychain"];
  if (option.storedAt) parts.push(`on ${new Date(option.storedAt).toLocaleDateString()}`);
  if (option.expiresAt) {
    const expires = new Date(option.expiresAt).toLocaleDateString();
    parts.push(
      option.expiringSoon ? `· expires ${expires}: make a new one` : `· expires ${expires}`,
    );
  }
  return `${parts.join(" ")}.`;
}

/**
 * One credential a provider can use in sandboxes: whether it is stored (never its value), Set or
 * Replace and Remove (this computer only), and for the subscription token the steps to make one.
 */
export function SignInOptionRow({
  provider,
  option,
  remote,
}: {
  provider: HardenProviderSignIn;
  option: HardenSignInOptionView;
  remote: boolean;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [making, setMaking] = useState(false);
  const done = (view: Awaited<ReturnType<typeof client.hardenSandboxes.signIn>>) =>
    queryClient.setQueryData(signInKey, view);
  const remove = useMutation({
    mutationFn: () => client.hardenSandboxes.removeSignIn(provider.provider, option.id),
    onSuccess: (view) => {
      done(view);
      toast.success(`${option.label} removed`, {
        description: provider.holders.length
          ? "Sandboxes that are running keep it in memory until they stop."
          : undefined,
      });
    },
    onError: (e) => toast.error(`${option.label} not removed`, { description: e.message }),
  });
  return (
    <div
      className="flex flex-wrap items-start justify-between gap-3 py-2"
      data-testid={`sign-in-option-${provider.provider}-${option.id}`}
    >
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">
          {option.label}
          {provider.using === option.id && (
            <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-2xs text-primary">
              used in sandboxes
            </span>
          )}
        </div>
        <p className="mt-0.5 text-2xs leading-relaxed text-muted-foreground">{option.help}</p>
        <p
          className={
            option.expiringSoon
              ? "mt-0.5 text-2xs text-status-waiting"
              : "mt-0.5 text-2xs text-muted-foreground"
          }
          data-testid="sign-in-option-state"
        >
          {storedText(option)} Given to the agent as {option.env.join(" and ")}.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {option.makeCommand && (
          <Button
            size="sm"
            variant="outline"
            disabled={remote}
            title={remote ? ON_THIS_COMPUTER : undefined}
            onClick={() => setMaking(true)}
            data-testid="sign-in-make"
          >
            Make one…
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={remote}
          title={remote ? ON_THIS_COMPUTER : undefined}
          onClick={() => setOpen(true)}
          data-testid="sign-in-set"
        >
          {option.set ? "Replace…" : "Set…"}
        </Button>
        {option.set && (
          <Button
            size="sm"
            variant="ghost"
            disabled={remote || remove.isPending}
            title={remote ? ON_THIS_COMPUTER : undefined}
            onClick={() => remove.mutate()}
            data-testid="sign-in-remove"
          >
            Remove
          </Button>
        )}
      </div>
      {open && (
        <CredentialDialog
          title={`${option.set ? "Replace" : "Set"} the ${option.label.toLowerCase()} ${provider.label} uses in sandboxes`}
          onClose={() => setOpen(false)}
          onSave={async (value) => {
            done(await client.hardenSandboxes.setSignIn(provider.provider, option.id, value));
            toast.success(`${option.label} saved in the keychain`);
          }}
        />
      )}
      {making && option.makeCommand && (
        <MakeTokenDialog
          command={option.makeCommand}
          label={provider.label}
          onClose={() => setMaking(false)}
        />
      )}
    </div>
  );
}

/**
 * The steps to make a subscription token, with a terminal of the app's own on this computer
 * running the command. The person runs it and approves in their browser; the app never reads the
 * terminal: the person copies the token it prints and pastes it into "Set…". The terminal is
 * killed when the dialog closes, and its output goes with it.
 */
function MakeTokenDialog({
  command,
  label,
  onClose,
}: {
  command: string;
  label: string;
  onClose: () => void;
}) {
  const [running, setRunning] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl" data-testid="sign-in-make-dialog">
        <DialogHeader>
          <DialogTitle>Make a subscription token for {label} in sandboxes</DialogTitle>
          <DialogDescription asChild>
            <ol className="list-decimal space-y-1 pl-5 text-[13px]">
              <li>
                Run <code className="rounded bg-muted px-1">{command}</code> in the terminal below
                (it runs on this computer, signed in as you are).
              </li>
              <li>Approve it in the browser window it opens, with your Claude subscription.</li>
              <li>Copy the token it prints. It is shown once, and lasts a year.</li>
              <li>
                Close this window, choose <strong>Set…</strong> beside "Subscription token" and
                paste it. It goes into the keychain; the app never reads this terminal.
              </li>
            </ol>
          </DialogDescription>
        </DialogHeader>
        <div className="h-72 overflow-hidden rounded-md border border-border">
          {running ? (
            <TerminalView sessionId={null} command={command} ephemeral />
          ) : (
            <div className="flex h-full items-center justify-center">
              <Button size="sm" onClick={() => setRunning(true)} data-testid="sign-in-make-run">
                Open a terminal and run {command}
              </Button>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
