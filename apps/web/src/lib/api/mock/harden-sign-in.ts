import {
  HARDEN_PROVIDER_SIGN_IN,
  HardenEndpointSettings,
  type HardenProviderSignIn,
  type HardenRepoProtection,
  type HardenSignInHolder,
  type HardenSignInTest,
  type HardenSignInTested,
  type HardenSignInView,
  hardenSignInTested,
  hardenSignInTestIsCurrent,
} from "@codeden/contracts";
import type { HardenSandboxesApi } from "../harden-sandboxes-api";
import { type MockProxyState, mockKeyDelivery, mockProxyState } from "./harden-proxy";

/**
 * Provider sign-in for sandboxes in the mock client (phase C6): nothing stored until a story or a
 * person sets one; values are kept as "set", never shown back. A value holding "signed-out" fails
 * the test, and one holding "unconfirmed" shows its key's delivery at the proxy as not confirmed
 * yet (C8), so each state of the section can be reached by hand.
 */

const DAY = 24 * 60 * 60_000;

export interface MockSignInState {
  /** `provider:option` → when it was stored (ISO), and whether its value "signs in". */
  stored: Map<string, { at: string; works: boolean }>;
  use: Map<string, string>;
  holders: Map<string, HardenSignInHolder[]>;
  tests: Map<string, HardenSignInTest>;
  remote: boolean;
  /** Each project's default branch protection. */
  protection: Map<string, HardenRepoProtection>;
  /** Keys at the provider's proxy (C8). */
  proxy: MockProxyState;
  /** OpenCode's OpenAI-compatible endpoint settings, per provider. */
  endpoints: Map<string, HardenEndpointSettings>;
}

export function mockSignInState(over: Partial<MockSignInState> = {}): MockSignInState {
  return {
    endpoints: new Map(),
    stored: new Map(),
    use: new Map(),
    holders: new Map(),
    tests: new Map(),
    remote: false,
    protection: new Map([["p-storefront", mockProtection()]]),
    proxy: mockProxyState(),
    ...over,
  };
}

/** The storefront's default branch: not protected, signatures not required. */
export function mockProtection(over: Partial<HardenRepoProtection> = {}): HardenRepoProtection {
  return {
    projectId: "p-storefront",
    repo: "acme/storefront",
    defaultBranch: "main",
    protected: false,
    signaturesRequired: false,
    checkedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    error: null,
    // No ruleset covers the other branches or the tags (final review, I-A).
    otherRefs: { branches: false, tags: false },
    ...over,
  };
}

function current(test: HardenSignInTest | undefined, now: HardenSignInTested | null) {
  return test && hardenSignInTestIsCurrent(test, now) ? test : null;
}

function row(state: MockSignInState, spec: (typeof HARDEN_PROVIDER_SIGN_IN)[number]) {
  const endpoint = state.endpoints.get(spec.provider) ?? null;
  const options = spec.options.map((o) => {
    const stored = state.stored.get(`${spec.provider}:${o.id}`);
    const expires = stored && o.lifetimeDays ? Date.parse(stored.at) + o.lifetimeDays * DAY : null;
    return {
      id: o.id,
      label: o.label,
      env: [...o.env],
      help: o.help,
      set: stored !== undefined,
      storedAt: stored?.at ?? null,
      expiresAt: expires === null ? null : new Date(expires).toISOString(),
      expiringSoon: expires !== null && expires - Date.now() <= 30 * DAY,
      makeCommand: o.makeCommand ?? null,
      ...(o.endpoint ? { endpoint: { settings: endpoint } } : {}),
    };
  });
  // An endpoint option is usable only with its settings saved too, as on the server.
  const usable = (o: (typeof options)[number]) => o.set && (!o.endpoint || !!o.endpoint.settings);
  const use = state.use.get(spec.provider) ?? "default";
  const chosen =
    use === "default" ? options.find(usable) : options.find((o) => o.id === use && usable(o));
  const reason = chosen
    ? null
    : use === "default"
      ? `${spec.label} has no sign-in for sandboxes yet`
      : `${spec.label} is set to use only: ${options.find((o) => o.id === use)?.label ?? use}, in sandboxes, and none is stored`;
  const provider: HardenProviderSignIn = {
    provider: spec.provider,
    label: spec.label,
    options,
    use,
    using: chosen?.id ?? null,
    reason,
    holders: state.holders.get(spec.provider) ?? [],
    // As the server: a result shows only while it is about the sign-in in use now.
    lastTest: current(state.tests.get(spec.provider), hardenSignInTested(chosen)),
    delivery: mockKeyDelivery(
      state.proxy,
      spec.provider,
      spec.options.find((o) => o.id === chosen?.id) ?? null,
    ),
  };
  return provider;
}

/** Why the provider can't start in a sandbox in the mock, as the server says it; null when it can. */
export function mockSignInRefusal(state: MockSignInState, provider: string | undefined) {
  const spec = provider ? HARDEN_PROVIDER_SIGN_IN.find((s) => s.provider === provider) : undefined;
  return spec ? row(state, spec).reason : null;
}

export function mockSignInApi(
  state: MockSignInState = mockSignInState(),
): Pick<
  HardenSandboxesApi,
  | "signIn"
  | "setSignIn"
  | "removeSignIn"
  | "setSignInUse"
  | "setSignInEndpoint"
  | "testSignIn"
  | "stopSignInHolders"
  | "protection"
  | "setKeyDelivery"
> {
  const view = (): HardenSignInView => ({
    providers: HARDEN_PROVIDER_SIGN_IN.filter((s) => !s.check.scripted).map((s) => row(state, s)),
    keychain: "keyring",
    remote: state.remote,
    testPlaces: [
      { backend: "docker", label: "Docker" },
      { backend: "fake-sandbox", label: "Scripted sandboxes" },
    ],
  });
  return {
    signIn: async () => view(),
    setSignIn: async (provider, option, value) => {
      state.stored.set(`${provider}:${option}`, {
        at: new Date().toISOString(),
        works: !value.includes("signed-out"),
      });
      // A value holding "unconfirmed" shows its CLI as not confirmed for the proxy (C8).
      if (value.includes("unconfirmed")) state.proxy.unconfirmed.add(`${provider}:${option}`);
      else state.proxy.unconfirmed.delete(`${provider}:${option}`);
      return view();
    },
    removeSignIn: async (provider, option) => {
      state.stored.delete(`${provider}:${option}`);
      return view();
    },
    setSignInUse: async (provider, use) => {
      state.use.set(provider, use);
      return view();
    },
    setSignInEndpoint: async (provider, settings) => {
      if (state.remote) throw new Error("Only the computer running the app can change this");
      state.endpoints.set(provider, HardenEndpointSettings.parse(settings));
      return view();
    },
    testSignIn: async (provider, backend) => {
      const spec = HARDEN_PROVIDER_SIGN_IN.find((s) => s.provider === provider);
      if (!spec) throw new Error(`${provider} can't sign in inside a sandbox`);
      const current = row(state, spec);
      const works = current.using
        ? (state.stored.get(`${provider}:${current.using}`)?.works ?? false)
        : false;
      const test: HardenSignInTest = {
        provider,
        backend,
        tested: hardenSignInTested(current.options.find((o) => o.id === current.using)),
        ok: works,
        version: "2.1.30 (mock)",
        auth: works ? "signed_in" : "signed_out",
        detail: works ? "Signed in with the credential sent for sandboxes" : "Not signed in",
        checkedAt: new Date().toISOString(),
      };
      state.tests.set(provider, test);
      return test;
    },
    stopSignInHolders: async (provider) => {
      const stopped = state.holders.get(provider) ?? [];
      state.holders.set(provider, []);
      return { stopped };
    },
    protection: async (projectId) =>
      state.protection.get(projectId) ?? mockProtection({ projectId }),
    setKeyDelivery: async (provider, mode) => {
      if (state.remote) throw new Error("Only the computer running the app can change this");
      state.proxy.delivery.set(provider, mode);
      const holders = state.holders.get(provider)?.length ?? 0;
      return { ...view(), applied: { running: holders, stopped: 0, failed: [] } };
    },
  };
}
