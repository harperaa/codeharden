import {
  type HardenEndpointSettings,
  type HardenProviderSignIn,
  type HardenSignInOptionView,
  hardenEndpointSuggestion,
  HardenEndpointSettings as Schema,
} from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { useSettings } from "@/components/settings/settings-ui";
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
import { signInKey } from "./sign-in-parts";

const ON_THIS_COMPUTER = "Sign-in for sandboxes is set on the computer running the app";

/** "https://api.example.com/v1 · acme/model-a (and 2 more models)". */
function summary(settings: HardenEndpointSettings): string {
  const more = settings.models.filter((m) => m !== settings.model).length;
  const models = more ? ` (and ${more} more model${more === 1 ? "" : "s"})` : "";
  return `${settings.baseUrl} · ${settings.providerId}/${settings.model}${models}`;
}

/**
 * OpenCode's OpenAI-compatible endpoint on its sign-in option's row: the saved base URL, provider
 * id and models (never the key, which is the row's own Set…), and the form that changes them.
 * This computer only, as the rest of the section.
 */
export function EndpointSettingsRow({
  provider,
  option,
  remote,
}: {
  provider: HardenProviderSignIn;
  option: HardenSignInOptionView;
  remote: boolean;
}) {
  const [open, setOpen] = useState(false);
  const settings = option.endpoint?.settings ?? null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2" data-testid="sign-in-endpoint">
      <p
        className={settings ? "text-2xs text-muted-foreground" : "text-2xs text-status-waiting"}
        data-testid="sign-in-endpoint-state"
      >
        {settings
          ? `Endpoint: ${summary(settings)}.`
          : "Endpoint not set: give its base URL and models, then Set… its key."}
      </p>
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-2xs"
        disabled={remote}
        title={remote ? ON_THIS_COMPUTER : undefined}
        onClick={() => setOpen(true)}
        data-testid="sign-in-endpoint-edit"
      >
        {settings ? "Change endpoint…" : "Set endpoint…"}
      </Button>
      {open && (
        <EndpointDialog provider={provider} saved={settings} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

function EndpointDialog({
  provider,
  saved,
  onClose,
}: {
  provider: HardenProviderSignIn;
  saved: HardenEndpointSettings | null;
  onClose: () => void;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const { settings: appSettings } = useSettings();
  // What the app's own settings name for OpenCode: offered, never filled in by itself.
  const suggestion = useMemo(() => hardenEndpointSuggestion(appSettings), [appSettings]);
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? "");
  const [providerId, setProviderId] = useState(saved?.providerId ?? "");
  const [model, setModel] = useState(saved?.model ?? "");
  const [others, setOthers] = useState(
    saved ? saved.models.filter((m) => m !== saved.model).join("\n") : "",
  );
  const draft = {
    baseUrl,
    providerId,
    model,
    models: others
      .split(/[\s,]+/)
      .map((m) => m.trim())
      .filter(Boolean),
  };
  const parsed = Schema.safeParse(draft);
  const problem = parsed.success ? null : (parsed.error.issues[0]?.message ?? "Not valid");
  const touched = baseUrl || providerId || model;
  const offer = suggestion.providerIds[0];
  const save = useMutation({
    mutationFn: () => {
      if (!parsed.success) throw new Error(problem ?? "Not valid");
      return client.hardenSandboxes.setSignInEndpoint(provider.provider, parsed.data);
    },
    onSuccess: (view) => {
      queryClient.setQueryData(signInKey, view);
      toast.success("Endpoint saved", {
        description:
          "Its key is the row's own Set…. The test checks that OpenCode takes this configuration (provider and model resolve), not the key or the endpoint itself.",
      });
      onClose();
    },
    onError: (e) => toast.error("Endpoint not saved", { description: e.message }),
  });
  const takeOffer = (id: string) => {
    const models = suggestion.models[id] ?? [];
    setProviderId(id);
    setModel(models[0] ?? "");
    setOthers(models.slice(1).join("\n"));
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="sign-in-endpoint-dialog">
        <DialogHeader>
          <DialogTitle>{provider.label}'s OpenAI-compatible endpoint in sandboxes</DialogTitle>
          <DialogDescription>
            Where OpenCode sends its requests in a sandbox, and the provider id and models it names
            them by. Not secret: kept in the app's sign-in file. A restricted sandbox allows this
            host for OpenCode's sessions instead of Anthropic's and OpenAI's.
          </DialogDescription>
        </DialogHeader>
        {offer && !saved && (
          <div
            className="rounded-md bg-primary/10 px-2.5 py-2 text-[13px] text-primary"
            data-testid="sign-in-endpoint-offer"
          >
            <p>
              The app's settings name OpenCode models of{" "}
              {suggestion.providerIds.map((id, i) => (
                <span key={id}>
                  {i > 0 && ", "}
                  <code>{id}</code> ({(suggestion.models[id] ?? []).join(", ")})
                </span>
              ))}
              . Fill the provider id and models in from them?
            </p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {suggestion.providerIds.map((id) => (
                <Button
                  key={id}
                  size="sm"
                  variant="outline"
                  onClick={() => takeOffer(id)}
                  data-testid={`sign-in-endpoint-use-${id}`}
                >
                  Use {id}
                </Button>
              ))}
            </div>
          </div>
        )}
        <p className="text-2xs text-muted-foreground">
          The app keeps no base URL or key for OpenCode's own providers (OpenCode's own config and
          login files are never read), so enter them here.
        </p>
        <form
          className="space-y-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (parsed.success) save.mutate();
          }}
        >
          <Field
            label="Base URL"
            hint="https:// only, a hostname on the default port, e.g. https://api.example.com/v1"
          >
            <Input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.example.com/v1"
              spellCheck={false}
              autoComplete="off"
              aria-label="Base URL"
              data-testid="sign-in-endpoint-url"
            />
          </Field>
          <Field
            label="Provider id"
            hint="What OpenCode names it by: the part before the / of a model id"
          >
            <Input
              value={providerId}
              onChange={(e) => setProviderId(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              aria-label="Provider id"
              data-testid="sign-in-endpoint-provider"
            />
          </Field>
          <Field label="Default model" hint="The model id the endpoint serves, as it expects it">
            <Input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              aria-label="Default model"
              data-testid="sign-in-endpoint-model"
            />
          </Field>
          <Field
            label="Other models (optional)"
            hint="One per line. A session that chose a model the endpoint doesn't list uses the default"
          >
            <textarea
              className="min-h-16 w-full rounded-md border border-border bg-background px-2 py-1.5 text-[13px]"
              value={others}
              onChange={(e) => setOthers(e.target.value)}
              spellCheck={false}
              aria-label="Other models"
              data-testid="sign-in-endpoint-models"
            />
          </Field>
          {touched && problem && (
            <p className="text-2xs text-status-waiting" data-testid="sign-in-endpoint-problem">
              {problem}
            </p>
          )}
          <DialogFooter className="mt-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!parsed.success || save.isPending}
              data-testid="sign-in-endpoint-save"
            >
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="block text-[13px]">
      <div className="mb-1 font-medium">{label}</div>
      {children}
      <div className="mt-0.5 text-2xs text-muted-foreground">{hint}</div>
    </div>
  );
}
