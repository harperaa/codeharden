import type { HardenKeyDelivery, HardenProviderSignIn } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useClient } from "@/lib/api";
import { appliedText } from "./applied-text";
import { signInKey } from "./sign-in-parts";

/**
 * Where a provider's API key goes in a sandbox that can inject it (phase C8): over the link
 * (into the runner's memory, C6's default) or at the provider's proxy (the sandbox holds a
 * placeholder; a rule in its network policy swaps it for the key on the API's requests). Offered
 * only where a backend can inject and the live check confirmed the CLI; this computer only.
 */
export function KeyDeliveryRow({
  provider,
  remote,
}: {
  provider: HardenProviderSignIn;
  remote: boolean;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const { delivery } = provider;
  const set = useMutation({
    mutationFn: (mode: HardenKeyDelivery) =>
      client.hardenSandboxes.setKeyDelivery(provider.provider, mode),
    onSuccess: (view) => {
      queryClient.setQueryData(signInKey, view);
      const text = appliedText(view.applied);
      toast.success(`${provider.label}: key delivery changed`, text ? { description: text } : {});
    },
    onError: (e) => toast.error("Not changed", { description: e.message }),
  });
  if (delivery.backends.length === 0) return null;
  const where = delivery.backends.join(", ");
  if (delivery.proxy === "not_offered" && delivery.mode === "link") {
    return (
      <p className="mt-2 text-2xs text-muted-foreground" data-testid="key-delivery-not-offered">
        Key delivery: over the link. {delivery.reason}.
      </p>
    );
  }
  const proxyDisabled = remote || set.isPending || delivery.proxy !== "available";
  const radio = "flex items-start gap-2 text-xs";
  return (
    <fieldset
      className="mt-2 rounded-md border border-border/70 px-3 py-2"
      data-testid="key-delivery"
      data-state={delivery.proxy}
    >
      <legend className="px-1 text-2xs font-medium text-muted-foreground">
        Key delivery in {where}
      </legend>
      <div className="flex flex-col gap-1.5">
        <label className={radio}>
          <input
            type="radio"
            name={`delivery-${provider.provider}`}
            checked={delivery.mode === "link"}
            disabled={remote || set.isPending}
            onChange={() => set.mutate("link")}
            data-testid="key-delivery-link"
          />
          <span>
            Over the link{" "}
            <span className="text-muted-foreground">(into the sandbox runner's memory)</span>
          </span>
        </label>
        <label className={`${radio} ${delivery.proxy !== "available" ? "opacity-60" : ""}`}>
          <input
            type="radio"
            name={`delivery-${provider.provider}`}
            checked={delivery.mode === "proxy"}
            disabled={proxyDisabled}
            onChange={() => set.mutate("proxy")}
            data-testid="key-delivery-proxy"
          />
          <span>
            At the provider's proxy
            {delivery.proxy === "not_confirmed" && (
              <span
                className="ml-1 rounded bg-muted px-1 text-2xs"
                data-testid="key-delivery-unconfirmed"
              >
                not confirmed yet
              </span>
            )}
          </span>
        </label>
      </div>
      <p className="mt-1.5 text-2xs text-muted-foreground">
        At the proxy the sandbox holds only a random placeholder: an agent there can't read the key,
        but it can still use it, since any request from the sandbox to the provider's API gets the
        key while the sandbox exists. The key itself is stored in the sandbox's network policy at{" "}
        {where} while the sandbox exists, and a rule there swaps the placeholder for it on requests
        to the provider's API. Switching applies to running sandboxes at once; a subscription token
        always goes over the link.
      </p>
      {delivery.swapSeenAt && (
        <p className="mt-1 text-2xs text-muted-foreground" data-testid="key-delivery-swap-seen">
          A turn got an answer after the key was laid at the proxy on{" "}
          {new Date(delivery.swapSeenAt).toLocaleString()}, as the sandbox's runner reported it: a
          good sign the swap works, not proof.
        </p>
      )}
      {(delivery.reason || delivery.note) && (
        <p
          className={
            delivery.proxy === "available"
              ? "mt-1 text-2xs text-muted-foreground"
              : "mt-1 text-2xs text-status-waiting"
          }
          data-testid="key-delivery-reason"
        >
          {delivery.reason ?? delivery.note}
        </p>
      )}
      {remote && (
        <p className="mt-1 text-2xs text-muted-foreground">
          Only the computer running the app changes where a key goes.
        </p>
      )}
    </fieldset>
  );
}
