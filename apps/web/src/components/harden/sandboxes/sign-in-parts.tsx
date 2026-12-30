import {
  type HardenProviderSignIn,
  type HardenSecretShape,
  type HardenSignInOptionView,
  hardenSignInSpec,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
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
import { ClientProvider, useClient } from "@/lib/api";
import { CredentialDialog } from "./credential-row";
import { EndpointSettingsRow } from "./endpoint-settings";
import { tokenCapturingClient } from "./token-capture";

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
  /** The token read from the "Make one…" terminal, until the Set… dialog it fills closes. */
  const [captured, setCaptured] = useState<string | null>(null);
  const shape = hardenSignInSpec(provider.provider)?.options.find((o) => o.id === option.id)?.shape;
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
        {option.endpoint && (
          <EndpointSettingsRow provider={provider} option={option} remote={remote} />
        )}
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
          title={`${option.set ? "Replace" : "Set"} the ${option.label} ${provider.label} uses in sandboxes`}
          shape={shape}
          initialValue={captured ?? ""}
          notice={captured ? capturedNotice(captured, shape?.prefix) : undefined}
          onClose={() => {
            setOpen(false);
            setCaptured(null);
          }}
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
          shape={shape}
          onCaptured={(token) => {
            setMaking(false);
            setCaptured(token);
            setOpen(true);
          }}
          onClose={() => setMaking(false)}
        />
      )}
    </div>
  );
}

/** What the Set… dialog says above a token read from the terminal (never any of the token). */
function capturedNotice(token: string, prefix: string | undefined): string {
  const starts = prefix && token.startsWith(prefix) ? `, starts with ${prefix}` : "";
  return `Token captured from the terminal (${token.length} characters${starts}): check it and press Save. Then Test on this row checks it in a throwaway sandbox.`;
}

/**
 * The steps to make a subscription token, with a terminal of the app's own on this computer
 * running the command. The person runs it and approves in their browser. When the command has
 * printed the token, the page reads it from the terminal's output it already draws
 * (`token-capture.ts`, in memory only) and hands it to the Set… dialog: nothing to select or copy.
 * If what was printed can't be read whole, it says so and the person pastes it by hand (Set…
 * removes the line breaks). The terminal is killed when the dialog closes, and its output goes
 * with it. The dialog is wide so the terminal is too, and the token usually fits on one line.
 */
function MakeTokenDialog({
  command,
  label,
  shape,
  onCaptured,
  onClose,
}: {
  command: string;
  label: string;
  shape: HardenSecretShape | undefined;
  onCaptured: (token: string) => void;
  onClose: () => void;
}) {
  const client = useClient();
  const [running, setRunning] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const captured = useRef(onCaptured);
  captured.current = onCaptured;
  const terminalClient = useMemo(
    () =>
      shape?.prefix
        ? tokenCapturingClient(client, shape, (capture) => {
            if (capture.kind === "found") captured.current(capture.value);
            else setUnreadable(true);
          })
        : client,
    [client, shape],
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-5xl" data-testid="sign-in-make-dialog">
        <DialogHeader>
          <DialogTitle>Make a subscription token for {label} in sandboxes</DialogTitle>
          <DialogDescription asChild>
            <ol className="list-decimal space-y-1 pl-5 text-[13px]">
              <li>
                Run <code className="rounded bg-muted px-1">{command}</code> in the terminal below
                (it runs on this computer, signed in as you are).
              </li>
              <li>Approve it in the browser window it opens, with your Claude subscription.</li>
              <li>
                When it prints the token, the app reads it from this terminal and opens{" "}
                <strong>Set…</strong> with it filled in: nothing to copy. Check it and press Save;
                it goes into the keychain. The token lasts a year.
              </li>
            </ol>
          </DialogDescription>
        </DialogHeader>
        {unreadable && (
          <p className="text-[13px] text-status-waiting" data-testid="sign-in-make-unreadable">
            A token was printed but couldn't be read whole. Copy it by hand, close this window and
            paste it into <strong>Set…</strong>: line breaks and spaces are removed for you.
          </p>
        )}
        <div className="h-72 overflow-hidden rounded-md border border-border">
          {running ? (
            <ClientProvider client={terminalClient}>
              <TerminalView sessionId={null} command={command} ephemeral />
            </ClientProvider>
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
