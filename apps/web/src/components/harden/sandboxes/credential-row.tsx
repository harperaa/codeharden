import type { HardenSandboxCredentialView, HardenSandboxesSettingsView } from "@codeden/contracts";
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
 * Set or Replace, and Remove. Changing one is this computer only.
 */
export function CredentialRow({
  backendLabel,
  field,
  remote,
}: {
  backendLabel: string;
  field: HardenSandboxCredentialView;
  remote: boolean;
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
          onSave={async (value) => {
            done(await client.hardenSandboxes.setCredential(field.key, value));
            toast.success(`${field.label} saved in the keychain`);
          }}
        />
      )}
    </SettingRow>
  );
}

/** The value is typed once, sent, and cleared: nothing on the page holds it afterwards. */
export function CredentialDialog({
  title,
  onClose,
  onSave,
}: {
  title: string;
  onClose: () => void;
  onSave: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");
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
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label="Value"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            data-testid="sandbox-credential-value"
          />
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
