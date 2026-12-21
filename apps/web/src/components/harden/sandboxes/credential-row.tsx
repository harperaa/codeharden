import {
  type HardenSandboxCredentialView,
  type HardenSandboxesSettingsView,
  type HardenSecretShape,
  type HardenTokenProblem,
  tidyPastedSecret,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useClient } from "@/lib/api";
import { sandboxSettingsKey, sandboxStatusKey } from "./use-sandboxes";

const ON_THIS_COMPUTER = "Credentials are set on the computer running the app";

/**
 * One credential a backend asks for: whether it is set (its value is never shown back), with
 * Set or Replace, and Remove. Changing one is this computer only. `notice` is a warning shown
 * under it and again in Replace (what stays behind when a credential that says where sandboxes
 * are made changes).
 */
export function CredentialRow({
  backendLabel,
  field,
  remote,
  notice = null,
}: {
  backendLabel: string;
  field: HardenSandboxCredentialView;
  remote: boolean;
  notice?: string | null;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const done = (view: HardenSandboxesSettingsView) => {
    queryClient.setQueryData(sandboxSettingsKey, view);
    void queryClient.invalidateQueries({ queryKey: sandboxStatusKey });
  };
  const remove = useMutation({
    mutationFn: () => client.hardenSandboxes.removeCredential(field.key),
    onSuccess: (view) => {
      done(view);
      toast.success(`${field.label} removed`);
    },
    onError: (e) => toast.error(`${field.label} not removed`, { description: e.message }),
  });
  return (
    <SettingRow
      label={field.label}
      help={
        <>
          {field.help && <span>{field.help} </span>}
          <span data-testid="sandbox-credential-state">
            {field.set ? "Set, in the keychain." : field.required ? "Not set: needed." : "Not set."}
          </span>
          {notice && (
            <span
              className="mt-1 block text-amber-700 dark:text-amber-400"
              data-testid="sandbox-credential-scope-notice"
            >
              {notice}
            </span>
          )}
        </>
      }
    >
      <div className="flex items-center gap-2" data-testid={`sandbox-credential-${field.key}`}>
        <Button
          size="sm"
          variant="outline"
          disabled={remote}
          title={remote ? ON_THIS_COMPUTER : undefined}
          onClick={() => setOpen(true)}
          data-testid="sandbox-credential-set"
        >
          {field.set ? "Replace…" : "Set…"}
        </Button>
        {field.set && (
          <Button
            size="sm"
            variant="ghost"
            disabled={remote || remove.isPending}
            title={remote ? ON_THIS_COMPUTER : undefined}
            onClick={() => remove.mutate()}
            data-testid="sandbox-credential-remove"
          >
            Remove
          </Button>
        )}
      </div>
      {open && (
        <CredentialDialog
          title={`${field.set ? "Replace" : "Set"} ${field.label.toLowerCase()} for ${backendLabel}`}
          onClose={() => setOpen(false)}
          notice={notice ?? undefined}
          onSave={async (value) => {
            done(await client.hardenSandboxes.setCredential(field.key, value));
            toast.success(`${field.label} saved in the keychain`);
          }}
        />
      )}
    </SettingRow>
  );
}

const WHITESPACE_NOTE = "Spaces and line breaks were removed from what you pasted.";

/** What the field says when a value doesn't look like a token of its shape (never the value). */
function problemNote(problem: HardenTokenProblem, prefix: string | undefined): string {
  if (problem === "length") return "It looks cut short or too long: check you copied all of it.";
  return `This doesn't look like one: it starts with ${prefix ?? "its prefix"} and has only letters, digits, - and _. Check you copied only the token.`;
}

/**
 * The value is typed once, sent, and cleared: nothing on the page holds it afterwards. With a
 * `shape`, a paste is tidied (`tidyPastedSecret`: spaces and line breaks inside removed, as the
 * server does too), a note says so, and a value that doesn't look like a token of the shape is
 * pointed out (it can still be saved). `initialValue` is one the page read for the person (the
 * token from the "Make one…" terminal), shown masked like a typed one, with `notice` above it.
 */
export function CredentialDialog({
  title,
  onClose,
  onSave,
  shape,
  initialValue = "",
  notice,
}: {
  title: string;
  onClose: () => void;
  onSave: (value: string) => Promise<void>;
  shape?: HardenSecretShape;
  initialValue?: string;
  notice?: string;
}) {
  const [value, setValue] = useState(initialValue);
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const change = (raw: string) => {
    if (!shape) return setValue(raw);
    const tidied = tidyPastedSecret(raw, shape);
    setValue(tidied.value);
    setPasteNote(
      [
        tidied.change === "whitespace" ? WHITESPACE_NOTE : null,
        tidied.problem ? problemNote(tidied.problem, shape.prefix) : null,
      ]
        .filter(Boolean)
        .join(" ") || null,
    );
  };
  const save = useMutation({
    mutationFn: () => onSave(value.trim()),
    onSuccess: () => {
      setValue("");
      onClose();
    },
    onError: (e) => toast.error("Not saved", { description: e.message }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            It is kept in this computer's keychain and only ever sent to the provider. The app never
            shows it again.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) save.mutate();
          }}
        >
          {notice && (
            <p
              className="mb-2 rounded-md bg-primary/10 px-2.5 py-1.5 text-[13px] text-primary"
              data-testid="sandbox-credential-notice"
            >
              {notice}
            </p>
          )}
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label="Value"
            value={value}
            onChange={(e) => change(e.target.value)}
            data-testid="sandbox-credential-value"
          />
          {pasteNote && (
            <p
              className="mt-1.5 text-2xs text-muted-foreground"
              data-testid="sandbox-credential-paste-note"
            >
              {pasteNote}
            </p>
          )}
          <DialogFooter className="mt-4">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!value.trim() || save.isPending}
              data-testid="sandbox-credential-save"
            >
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
