import { HARDEN_PROD_PREVIEW_COPY_AVAILABLE } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { SettingRow } from "@/components/settings/settings-ui";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { prodPreviewKey } from "./use-prod-preview";

/**
 * Settings › Dev previews: whether a prod preview may be offered your stored credentials at all.
 * Off by default; on this computer only. The help says why before anyone switches it on
 * (`docs/codeharden-prod-preview.md`, "The credentials option").
 */
export function ProdPreviewCredentialsSetting({
  remote,
  copyAvailable = HARDEN_PROD_PREVIEW_COPY_AVAILABLE,
}: {
  remote: boolean;
  /** Test seam only: the app's is `HARDEN_PROD_PREVIEW_COPY_AVAILABLE` (off in this version). */
  copyAvailable?: boolean;
}) {
  // The option comes with a copy of your setup, which isn't available in this version.
  return copyAvailable ? <CredentialsSetting remote={remote} /> : null;
}

function CredentialsSetting({ remote }: { remote: boolean }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const key = [...prodPreviewKey, "settings"] as const;
  const settings = useQuery({ queryKey: key, queryFn: () => client.prodPreview.settings() });
  const save = useMutation({
    mutationFn: (credentialsOption: boolean) =>
      client.prodPreview.setSettings({ credentialsOption }),
    onSuccess: (next) => queryClient.setQueryData(key, next),
    onError: (error: Error) => toast.error("Not saved", { description: error.message }),
  });
  return (
    <SettingRow
      label="Prod preview: offer my stored credentials"
      help={
        <>
          A prod preview runs a branch's code as you. With this on, the copy-of-my-setup start can
          let that code's server read your stored sign-ins (read only, asked each time). Switching
          it on, and every such start, must also be allowed in a dialog on this computer's screen
          (macOS only). The keychain may then ask whether node may read them: choose Allow, never
          Always Allow, which would let every node program read them from then on. Off by default.
          {save.isPending && save.variables && (
            <span className="block font-medium text-foreground" data-testid="prod-preview-waiting">
              Waiting for you to choose Allow in the dialog on your screen…
            </span>
          )}
        </>
      }
    >
      <Switch
        size="sm"
        aria-label="Offer my stored credentials to prod previews"
        data-testid="prod-preview-credentials-setting"
        checked={settings.data?.credentialsOption ?? false}
        disabled={remote || !settings.data || save.isPending}
        onCheckedChange={(on) => save.mutate(on)}
      />
    </SettingRow>
  );
}
