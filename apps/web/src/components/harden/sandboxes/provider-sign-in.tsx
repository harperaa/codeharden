import {
  type HardenProviderSignIn,
  type HardenSignInView,
  hardenSignInTested,
  hardenSignInTestIsCurrent,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { SettingsSection } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { KeyDeliveryRow } from "./key-delivery";
import { SignInOptionRow, signInKey } from "./sign-in-parts";
import { liveSandboxesKey } from "./use-sandboxes";

const select =
  "h-8 rounded-md border border-border bg-background px-2 text-xs disabled:cursor-not-allowed disabled:opacity-50";

/**
 * "Provider sign-in for sandboxes" on the Sandboxes page (`docs/codeharden-cloud-sandboxes.md`
 * §9.2, phase C6): per provider, which credential its sessions use in a sandbox (Docker's or a
 * cloud backend's), each stored or not (never shown back), a test in a throwaway sandbox, and the
 * running sandboxes that still hold one. Values and choices are this computer's to change.
 */
export function ProviderSignInSection() {
  const client = useClient();
  const query = useQuery({ queryKey: signInKey, queryFn: () => client.hardenSandboxes.signIn() });
  const view = query.data;
  if (!view) return null;
  return (
    <div data-testid="sandbox-sign-in">
      <SettingsSection
        title="Provider sign-in for sandboxes"
        description="What an agent signs in with when its session runs in a sandbox. Each value is kept in this computer's keychain and sent only to the sandbox of a session of that provider, into its runner's memory; your own sign-in on this computer isn't copied."
      >
        {view.providers.map((provider) => (
          <ProviderRow key={provider.provider} provider={provider} view={view} />
        ))}
      </SettingsSection>
    </div>
  );
}

/** What the test of an endpoint checks, and what it doesn't. */
const ENDPOINT_TEST_NOTE =
  "Checks that OpenCode takes the endpoint's configuration (its provider and model resolve), with no model call. It doesn't check the key or reach the endpoint.";

/** "A if stored, else B" (two options), "The first stored: A, B or C" (more). */
function defaultLabel(provider: HardenProviderSignIn): string {
  const labels = provider.options.map((o) => o.label);
  if (labels.length <= 2) return `${labels[0]} if stored, else ${labels[1]}`;
  return `The first stored: ${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
}

function ProviderRow({
  provider,
  view,
}: {
  provider: HardenProviderSignIn;
  view: HardenSignInView;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const { remote } = view;
  const [place, setPlace] = useState(view.testPlaces[0]?.backend ?? "");
  const use = useMutation({
    mutationFn: (next: string) => client.hardenSandboxes.setSignInUse(provider.provider, next),
    onSuccess: (next) => queryClient.setQueryData(signInKey, next),
    onError: (e) => toast.error("Not changed", { description: e.message }),
  });
  /** The option in use is an endpoint: its test checks the configuration only. */
  const inUse = provider.options.find((o) => o.id === provider.using);
  const atEndpoint = !!inUse?.endpoint;
  // The server sends only a current result; checked again so a stale view never shows one.
  const lastTest = hardenSignInTestIsCurrent(provider.lastTest, hardenSignInTested(inUse))
    ? provider.lastTest
    : null;
  const test = useMutation({
    mutationFn: () => client.hardenSandboxes.testSignIn(provider.provider, place),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: signInKey });
      // What the test was sent, not what the page shows now (it may have changed meanwhile).
      if (result.ok && result.tested?.endpoint) {
        toast.success(`${provider.label} takes the endpoint's configuration in a sandbox`, {
          description: ENDPOINT_TEST_NOTE,
        });
      } else if (result.ok) toast.success(`${provider.label}: signed in inside a sandbox`);
      else toast.error(`${provider.label}: ${result.detail ?? "not signed in"}`);
    },
    onError: (e) => toast.error("The test didn't run", { description: e.message }),
  });
  const stop = useMutation({
    mutationFn: () => client.hardenSandboxes.stopSignInHolders(provider.provider),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: signInKey });
      void queryClient.invalidateQueries({ queryKey: liveSandboxesKey });
      toast.success(
        `${result.stopped.length} sandbox${result.stopped.length === 1 ? "" : "es"} stopped`,
      );
    },
    onError: (e) => toast.error("Not stopped", { description: e.message }),
  });
  const choices = provider.options.length > 1;
  const removedButHeld = provider.holders.length > 0 && provider.using === null;
  return (
    <div className="px-4 py-3.5" data-testid={`sign-in-provider-${provider.provider}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[13.5px] font-medium">{provider.label}</div>
        {choices && (
          <label className="flex items-center gap-1.5 text-xs">
            Sandboxes use
            <select
              aria-label={`What ${provider.label} uses in sandboxes`}
              className={select}
              value={provider.use}
              disabled={remote || use.isPending}
              onChange={(e) => use.mutate(e.target.value)}
              data-testid="sign-in-use"
            >
              <option value="default">{defaultLabel(provider)}</option>
              {provider.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label} only
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p
        className={
          provider.reason
            ? "mt-1 text-2xs text-status-waiting"
            : "mt-1 text-2xs text-muted-foreground"
        }
        data-testid="sign-in-status"
      >
        {provider.reason ??
          `Sessions in sandboxes sign in with: ${provider.options.find((o) => o.id === provider.using)?.label}.`}
      </p>
      <div className="mt-1 divide-y divide-border/60">
        {provider.options.map((option) => (
          <SignInOptionRow key={option.id} provider={provider} option={option} remote={remote} />
        ))}
      </div>
      <KeyDeliveryRow provider={provider} remote={remote} />
      {provider.holders.length > 0 && (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/60 px-3 py-2 text-2xs"
          data-testid="sign-in-holders"
        >
          <span>
            {provider.holders.length} running sandbox{provider.holders.length === 1 ? "" : "es"}{" "}
            {removedButHeld
              ? "still hold the removed credential in memory until they stop."
              : "hold what they were sent until they stop; a change reaches them when they link again."}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
            data-testid="sign-in-stop-holders"
          >
            Stop sandboxes using it
          </Button>
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        {view.testPlaces.length > 0 ? (
          <>
            <select
              aria-label={`Where to test ${provider.label}'s sign-in`}
              className={select}
              value={place}
              onChange={(e) => setPlace(e.target.value)}
            >
              {view.testPlaces.map((p) => (
                <option key={p.backend} value={p.backend}>
                  {p.label}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="outline"
              disabled={remote || test.isPending || !place}
              onClick={() => test.mutate()}
              data-testid="sign-in-test"
            >
              {test.isPending ? "Testing…" : "Test in a sandbox"}
            </Button>
            {remote && (
              <span className="text-muted-foreground">
                A test makes a sandbox, so it runs from the computer running the app.
              </span>
            )}
          </>
        ) : (
          <span className="text-muted-foreground">No sandbox can be used to test it now.</span>
        )}
        {lastTest && (
          <span
            className={lastTest.ok ? "text-status-done" : "text-status-failed"}
            data-testid="sign-in-last-test"
          >
            {lastTest.ok
              ? lastTest.tested?.endpoint
                ? "✓ Configuration taken"
                : "✓ Signed in"
              : "✗ Not signed in"}
            {lastTest.version ? ` · ${lastTest.version}` : ""}
            {lastTest.detail && !lastTest.ok ? ` · ${lastTest.detail}` : ""}
          </span>
        )}
      </div>
      <p className="mt-1 text-2xs text-muted-foreground">
        {atEndpoint
          ? `The test runs in a throwaway sandbox (a cloud one bills its short run). ${ENDPOINT_TEST_NOTE}`
          : "The test starts a throwaway sandbox, runs the CLI's version and sign-in status (no model call) and removes it; a cloud sandbox bills its short run."}
      </p>
    </div>
  );
}
