import {
  HARDEN_PROD_PREVIEW_COPY_AVAILABLE,
  type ProdPreviewHomeMode,
  type ProdPreviewOption,
  type ProdPreviewPlan,
  type StartProdPreviewRequest,
} from "@codeden/contracts";
import { useState } from "react";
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

const HOMES: Array<{ mode: ProdPreviewHomeMode; label: string; key: "empty" | "copy" | "kept" }> = [
  { mode: "empty", label: "Empty", key: "empty" },
  { mode: "copy", label: "Copy of my setup", key: "copy" },
  { mode: "kept", label: "Reuse the home kept from the last run", key: "kept" },
];

/**
 * The one question before a prod preview starts (`docs/codeharden-prod-preview.md`): the exact
 * commands, the branch and head, the port and the home, and how the home is filled. Only
 * "Allow and start" sends a start; nothing here is remembered, the credentials tick least of all.
 */
export function ProdPreviewConfirmDialog({
  plan,
  starting,
  onStart,
  onCancel,
  onConfirmRepository,
  copyAvailable = HARDEN_PROD_PREVIEW_COPY_AVAILABLE,
}: {
  /** What the server offers; null keeps the dialog closed. */
  plan: ProdPreviewPlan | null;
  starting: boolean;
  onStart: (req: StartProdPreviewRequest) => void;
  onCancel: () => void;
  /** Ask the person to confirm the project's new repository, on their screen. */
  onConfirmRepository?: (projectId: string) => void;
  /** Test seam only: the app's is `HARDEN_PROD_PREVIEW_COPY_AVAILABLE` (off in this version). */
  copyAvailable?: boolean;
}) {
  return (
    <AlertDialog open={plan !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col"
        data-testid="prod-preview-confirm"
      >
        {plan && (
          <Body
            plan={plan}
            starting={starting}
            onStart={onStart}
            onConfirmRepository={onConfirmRepository}
            copyAvailable={copyAvailable}
          />
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Body({
  plan,
  starting,
  onStart,
  onConfirmRepository,
  copyAvailable,
}: {
  plan: ProdPreviewPlan;
  starting: boolean;
  onStart: (req: StartProdPreviewRequest) => void;
  onConfirmRepository?: (projectId: string) => void;
  copyAvailable: boolean;
}) {
  const homes = copyAvailable ? HOMES : HOMES.filter((h) => h.mode !== "copy");
  const [mode, setMode] = useState<ProdPreviewHomeMode>("empty");
  const [credentials, setCredentials] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const withCredentials = mode === "copy" && credentials;
  const protectedChanged = plan.protectedChanged;
  const needsAck = withCredentials && (protectedChanged === null || protectedChanged.length > 0);
  const chosen: ProdPreviewOption = plan[mode];
  const blocked =
    plan.refusal !== null || !plan.head || !chosen.available || (needsAck && !acknowledged);
  return (
    <>
      <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 scroll-thin">
        <AlertDialogHeader>
          <AlertDialogTitle>Build this branch and run it beside the app?</AlertDialogTitle>
          <AlertDialogDescription>
            The app checks out the commit below in a folder of its own, builds it as the real
            package and starts it as a second instance, on its own port and home, while this one
            keeps running. Uncommitted work in the worktree isn't built. It runs that commit's code
            as you, with access to everything you can read, including what an agent wrote; install
            runs the dependencies' install scripts, as the release build does, without your stored
            credentials. It is a source build: it never updates itself, and it isn't the signed
            desktop app.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {plan.refusal && (
          <p className="text-xs text-status-failed" data-testid="prod-preview-refusal">
            {plan.refusal}
          </p>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Builds</dt>
          <dd className="font-mono" data-testid="prod-preview-branch">
            {plan.branch ?? "(detached)"} @ {plan.head?.slice(0, 12) ?? "?"}
          </dd>
          <dt className="text-muted-foreground">Changed files</dt>
          <dd data-testid="prod-preview-changed">
            {plan.changedFiles === null
              ? "Unknown"
              : `${plan.changedFiles} from ${plan.defaultBranch ?? "the default branch"}${plan.baseCommit ? ` at ${plan.baseCommit.slice(0, 12)}` : ""}`}
          </dd>
          <dt className="text-muted-foreground">Repository</dt>
          <dd className="font-mono" data-testid="prod-preview-repository">
            {plan.baseRepository ?? "None recorded: what changed can't be told"}
          </dd>
          {plan.repositoryChanged && (
            <dd
              className="col-span-2 text-status-failed"
              data-testid="prod-preview-repository-changed"
            >
              The project was first recorded with {plan.firstRepository ?? "no GitHub repository"},
              not this one, so what the branch changes can't be told against it.
              {plan.projectId && onConfirmRepository && (
                <button
                  type="button"
                  className="ml-1 underline"
                  data-testid="prod-preview-confirm-repository"
                  onClick={() => plan.projectId && onConfirmRepository(plan.projectId)}
                >
                  It moved: confirm on my screen
                </button>
              )}
            </dd>
          )}
          {plan.originMismatch && (
            <dd
              className="col-span-2 text-status-failed"
              data-testid="prod-preview-origin-mismatch"
            >
              This worktree's origin isn't that repository, so what the branch changes can't be told
              and your credentials can't be offered.
            </dd>
          )}
          <dt className="text-muted-foreground">Port</dt>
          <dd className="font-mono">{plan.port ?? "none free"}</dd>
          <dt className="text-muted-foreground">Home</dt>
          <dd className="font-mono break-all">{plan.home}</dd>
        </dl>
        <div className="space-y-1 text-xs">
          {plan.commands.map((c) => (
            <pre
              key={c.name}
              className="overflow-auto rounded-md bg-muted/60 px-3 py-1.5 font-mono text-[11.5px] whitespace-pre-wrap wrap-anywhere"
            >
              {c.command}
            </pre>
          ))}
        </div>
        <fieldset className="space-y-2 text-xs" data-testid="prod-preview-homes">
          <legend className="mb-1 text-2xs text-muted-foreground">Fill its home with</legend>
          {homes.map(({ mode: m, label, key }) => {
            const option = plan[key];
            return (
              <label key={m} className="flex items-start gap-2">
                <input
                  type="radio"
                  name="prod-preview-home"
                  value={m}
                  checked={mode === m}
                  disabled={!option.available}
                  onChange={() => {
                    setMode(m);
                    setCredentials(false);
                    setAcknowledged(false);
                  }}
                  data-testid={`prod-preview-home-${m}`}
                />
                <span>
                  {label}
                  {!option.available && option.reason && (
                    <span className="block text-muted-foreground">{option.reason}</span>
                  )}
                </span>
              </label>
            );
          })}
          {!copyAvailable && (
            <p
              className="text-2xs text-muted-foreground"
              data-testid="prod-preview-copy-unavailable"
            >
              An identical copy of your setup isn't available yet.
            </p>
          )}
        </fieldset>
        {chosen.notes.length > 0 && (
          <ul
            className="list-disc space-y-1 pl-5 text-2xs text-muted-foreground"
            data-testid="prod-preview-notes"
          >
            {chosen.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
        {mode === "copy" && (
          <div className="space-y-2 rounded-md border border-border p-3 text-xs">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={credentials}
                disabled={!plan.credentials.available}
                onChange={(e) => {
                  setCredentials(e.target.checked);
                  setAcknowledged(false);
                }}
                data-testid="prod-preview-credentials"
              />
              <span>
                Let this preview use my stored credentials (GitHub sign-in, provider tokens, Vercel)
                {!plan.credentials.available && plan.credentials.reason && (
                  <span className="block text-muted-foreground">{plan.credentials.reason}</span>
                )}
              </span>
            </label>
            {credentials && (
              <p
                className="text-2xs text-status-failed"
                data-testid="prod-preview-credentials-warning"
              >
                Asked on every start, never remembered, and recorded in this session's timeline.
                After Allow and start, a dialog on this computer's screen asks again: it starts only
                when you choose Allow there. Only the built server gets them, when it starts. The
                app's own code only reads them, but this commit's code runs as you and could read or
                use them, and your other sign-ins: tick this only for code you would run yourself.
                Anything it pushes, comments or opens on GitHub, and any sandbox it makes, is real
                and under your account. Its home is deleted when it stops.
              </p>
            )}
            {needsAck && (
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                  data-testid="prod-preview-acknowledge"
                />
                <span>
                  {protectedChanged === null
                    ? "What this commit changes couldn't be told. Run it with my credentials anyway."
                    : `This commit changes protected, credential or dependency files that aren't on ${plan.defaultBranch ?? "the default branch"}:${protectedChanged.slice(0, 8).join(", ")}${protectedChanged.length > 8 ? ` and ${protectedChanged.length - 8} more` : ""}. Run it with my credentials anyway.`}
                </span>
              </label>
            )}
          </div>
        )}
      </div>
      <AlertDialogFooter className="shrink-0">
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction
          data-testid="prod-preview-confirm-start"
          disabled={blocked || starting}
          onClick={(event) => {
            event.preventDefault();
            if (blocked || !plan.head) return;
            onStart({
              confirm: true,
              homeMode: mode,
              credentials: withCredentials,
              acknowledgeProtected: needsAck && acknowledged,
              head: plan.head,
              baseCommit: plan.baseCommit,
            });
          }}
        >
          {starting && withCredentials ? "Waiting for Allow on your screen…" : "Allow and start"}
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}
