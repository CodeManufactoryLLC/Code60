import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import { KeyEntryForm, OpenRouterKeyRow, ReadOnlyKeyRow } from "./openrouter-key.js";
import { type KeyRowState, keyRowEditable } from "./openrouter-key-model.js";
import { type ProviderManagement, providerActionReasons } from "./provider-management.js";
import { ProvidersPage } from "./providers-page.js";

const snapshot = {
  orchestration: { allowAll: false },
  agentSetup: {
    complete: true,
    primary: "claude",
    enabled: ["claude", "codex"],
    session: null,
    management: { blockedReason: null },
    providers: ["claude", "codex", "droid"].map((id) => ({ id, name: id, logo: id, guidance: "" })),
  },
  modelDefaults: {
    version: 1,
    providers: {
      claude: { worker: [{ configId: "model", name: "Claude model", value: "c" }] },
      codex: { orchestrator: [{ configId: "model", name: "Codex model", value: "x" }] },
    },
  },
} as Snapshot;
const management: ProviderManagement = {
  pending: false,
  error: "",
  addReason: null,
  mode: null,
  provider: null,
  act: vi.fn(async () => {}),
  signIn: vi.fn(),
  clearDefault: vi.fn(async () => {}),
  setCodeMode: vi.fn(async () => {}),
  add: vi.fn(),
  closeSetup: vi.fn(),
};
const api = { modelDefault: async () => {} } as unknown as ApplicationClient;

it("lists enabled providers in the saved order with their menus, defaults and one primary label", () => {
  const html = renderToStaticMarkup(
    <ProvidersPage snapshot={snapshot} api={api} management={management} />,
  );
  const rows = [...html.matchAll(/<li\b[^>]*>(.*?)<\/li>/gs)].map((match) => match[1]);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain("<h2>claude (Primary)</h2>");
  expect(rows[0]).toContain('aria-label="More actions for claude"');
  expect(rows[0]).toContain("Claude model");
  expect(rows[0]).toContain('aria-label="Clear claude worker model default"');
  expect(rows[1]).toContain("<h2>codex</h2>");
  expect(rows[1]).toContain("Codex model");
  expect(rows[1]).toContain('aria-label="Clear codex orchestrator model default"');
  expect(html).not.toContain('aria-label="Open ');
});

it("offers the Code Mode switch only on providers that have Code Mode, showing the saved choice", () => {
  const setup = snapshot.agentSetup;
  if (!setup) throw new Error("Missing setup");
  const withBuiltIn = (codeModeOff: Snapshot["codeModeOff"]) =>
    ({
      ...snapshot,
      codeModeOff,
      agentSetup: {
        ...setup,
        enabled: ["code60", "claude"],
        providers: [...setup.providers, { id: "code60", name: "Code60", logo: "code60" }],
      },
    }) as Snapshot;
  const client = {
    ...api,
    setCodeModeOff: async () => {},
    openRouterKey: async () => ({ source: "none" }),
  } as unknown as ApplicationClient;
  const rows = (value: Snapshot, using = client) =>
    [
      ...renderToStaticMarkup(
        <ProvidersPage snapshot={value} api={using} management={management} />,
      ).matchAll(/<li\b[^>]*>(.*?)<\/li>/gs),
    ].map((match) => match[1] ?? "");
  const [builtIn, claude] = rows(withBuiltIn({}));
  expect(builtIn).toContain('id="code-mode-code60-label">Code Mode</span>');
  expect(builtIn).toMatch(/aria-checked="true"/);
  expect(builtIn).toContain("Approving a script approves every tool call in it.");
  // A provider the compatibility matrix has not verified gets no switch: it is already off.
  expect(claude).not.toContain("Code Mode");
  expect(rows(withBuiltIn({ code60: true }))[0]).toMatch(/aria-checked="false"/);
  // Without a backend that can save it, the switch shows but cannot be changed.
  expect(rows(withBuiltIn({}), api)[0]).toMatch(
    /role="switch"[^>]*disabled=""|disabled=""[^>]*role="switch"/,
  );
});

it("keeps Add Provider present and disabled when all providers are added and shares errors", () => {
  const html = renderToStaticMarkup(
    <ProvidersPage
      snapshot={snapshot}
      api={api}
      management={{
        ...management,
        addReason: "All supported providers are connected",
        error: "Save failed. Retry.",
      }}
    />,
  );
  expect(html).toMatch(/<button[^>]*disabled=""/);
  expect(html).toContain('title="All supported providers are connected"');
  expect(html).toMatch(/role="alert"[\s\S]*Save failed. Retry./);
});

it("derives primary and work restrictions consistently for every management surface", () => {
  const setup = snapshot.agentSetup;
  expect(providerActionReasons(setup, "claude")).toEqual({
    disconnect: "Set another provider as primary first",
    move: null,
    primary: "This is already the primary provider",
    signIn: "Sign in with this provider's own command, then start a new chat",
  });
  expect(providerActionReasons(setup, "codex")).toEqual({
    disconnect: null,
    move: null,
    primary: null,
    signIn: "Sign in with this provider's own command, then start a new chat",
  });
  expect(providerActionReasons(setup, "droid").primary).toContain("verify");
  expect(providerActionReasons(setup, "codex", true).disconnect).toContain("Wait");
  expect(providerActionReasons(undefined, "codex").disconnect).toContain("unavailable");
  if (!setup) throw new Error("Missing setup");
  expect(
    providerActionReasons(
      { ...setup, management: { blockedReason: "Finish active work" } },
      "codex",
    ),
  ).toEqual({
    disconnect: "Finish active work",
    move: "Finish active work",
    primary: "Finish active work",
    signIn: "Finish active work",
  });
  const busySetup = {
    ...setup,
    providers: setup.providers.map((item) => ({ ...item, loginMethods: ["default" as const] })),
    management: {
      blockedReason: null,
      primaryBlockedReason: "Finish or stop active agent work before changing the primary provider",
      busyProviders: ["claude"],
    },
  };
  expect(providerActionReasons(busySetup, "codex")).toEqual({
    disconnect: null,
    move: null,
    primary: "Finish or stop active agent work before changing the primary provider",
    signIn: null,
  });
  expect(
    providerActionReasons(
      { ...busySetup, management: { ...busySetup.management, busyProviders: ["codex"] } },
      "codex",
    ).disconnect,
  ).toContain("using this provider");
});

it("offers signing in again only for connected providers Code60 can sign in to", () => {
  const setup = snapshot.agentSetup;
  if (!setup) throw new Error("Missing setup");
  const signs = {
    ...setup,
    providers: setup.providers.map((item) => ({ ...item, loginMethods: ["default" as const] })),
  };
  // The primary may sign in again: it keeps its role and every other connection.
  expect(providerActionReasons(signs, "claude").signIn).toBeNull();
  expect(providerActionReasons(signs, "droid").signIn).toBe(
    "Connect and verify this provider first",
  );
  expect(providerActionReasons(signs, "claude", true).signIn).toContain("Wait");
  expect(providerActionReasons(setup, "claude").signIn).toContain("own command");
});

it("allows only the sole connected primary to disconnect and shows an empty state with none", () => {
  const setup = snapshot.agentSetup;
  if (!setup) throw new Error("Missing setup");
  const sole = { ...setup, enabled: ["claude"] };
  expect(providerActionReasons(sole, "claude")).toEqual({
    disconnect: null,
    move: null,
    primary: "This is already the primary provider",
    signIn: "Sign in with this provider's own command, then start a new chat",
  });
  expect(
    providerActionReasons(
      { ...sole, management: { blockedReason: "Finish active work" } },
      "claude",
    ).disconnect,
  ).toBe("Finish active work");
  expect(providerActionReasons(setup, "claude").disconnect).toBe(
    "Set another provider as primary first",
  );
  const none = {
    ...snapshot,
    agentSetup: { ...setup, complete: false, primary: null, enabled: [] },
  };
  const html = renderToStaticMarkup(
    <ProvidersPage snapshot={none as Snapshot} api={api} management={management} />,
  );
  expect(html).toContain("No providers.");
  expect(html).not.toContain("<li");
  expect(
    renderToStaticMarkup(<ProvidersPage snapshot={snapshot} api={api} management={management} />),
  ).not.toContain("No providers.");
});

it("shows write-only OpenRouter key management only on the Code60 Agent row", () => {
  const withCode60 = {
    ...snapshot,
    agentSetup: {
      ...snapshot.agentSetup,
      primary: "code60",
      enabled: ["code60", "claude"],
      providers: [
        { id: "code60", name: "Code60 Agent", logo: "code60", guidance: "" },
        ...(snapshot.agentSetup?.providers ?? []),
      ],
    },
  } as Snapshot;
  const keyApi = {
    ...api,
    openRouterKey: vi.fn(async () => ({ status: "configured" as const })),
  } as unknown as ApplicationClient;
  const html = renderToStaticMarkup(
    <ProvidersPage snapshot={withCode60} api={keyApi} management={management} />,
  );
  const rows = [...html.matchAll(/<li\b[^>]*>(.*?)<\/li>/gs)].map((match) => match[1] ?? "");
  // Until the backend answers, the row shows a status and offers no key entry.
  expect(rows[0]).toContain("OpenRouter API key");
  expect(rows[0]).toContain("Checking…");
  expect(rows[0]).not.toContain('type="password"');
  expect(rows[1]).not.toContain("OpenRouter");
  const without = renderToStaticMarkup(
    <ProvidersPage snapshot={withCode60} api={api} management={management} />,
  );
  expect(without).not.toContain("OpenRouter");
});

it("offers key entry only after the backend confirms an editable status", () => {
  const states: KeyRowState[] = [
    "loading",
    "failed",
    "environment",
    "configured",
    "temporary",
    "missing",
    "locked",
    "unavailable",
  ];
  expect(states.filter((state) => !keyRowEditable(state))).toEqual([
    "loading",
    "failed",
    "environment",
  ]);
  for (const state of ["loading", "failed", "environment"] as const) {
    const html = renderToStaticMarkup(<ReadOnlyKeyRow state={state} />);
    expect(html).toContain('role="status"');
    // Nothing to type into and nothing to press while the key cannot be changed here.
    expect(html).not.toMatch(/<input|<button|<form/);
  }
  // A failed status request is not reported as a missing keychain.
  const failed = renderToStaticMarkup(<ReadOnlyKeyRow state="failed" />);
  expect(failed).toContain("Could not read the key status");
  expect(failed).not.toContain("keychain");
  const environment = renderToStaticMarkup(<ReadOnlyKeyRow state="environment" />);
  expect(environment).toContain("Set by environment");
  // Only a check in progress, which usually ends in key entry, holds that form's height.
  expect(renderToStaticMarkup(<ReadOnlyKeyRow state="loading" />)).toContain(
    '<span class="openrouter-key-field-space" aria-hidden="true"></span>',
  );
  expect(failed).not.toContain("openrouter-key-field-space");
  expect(environment).not.toContain("openrouter-key-field-space");
});

it("renders write-only key entry for each confirmed editable status", () => {
  const form = (status: Parameters<typeof KeyEntryForm>[0]["status"]) =>
    renderToStaticMarkup(
      <KeyEntryForm status={status} pending={false} error="" onSet={() => {}} onClear={() => {}} />,
    );
  for (const status of ["configured", "temporary", "missing", "locked", "unavailable"] as const) {
    const html = form(status);
    expect(html).toContain('aria-label="OpenRouter API key"');
    expect(html).toContain('type="password"');
  }
  // Remove is offered only for a key that is held; no keychain means consent to memory only.
  expect(form("configured")).toContain("Remove");
  expect(form("missing")).not.toContain("Remove");
  expect(form("unavailable")).toContain("Keep until restart");
  expect(form("configured")).toContain("Save");
});

it("shows only a status, with no key entry, until the status request answers", () => {
  const api = {
    openRouterKey: vi.fn(() => new Promise<never>(() => {})),
  } as unknown as ApplicationClient;
  const html = renderToStaticMarkup(<OpenRouterKeyRow api={api} />);
  expect(html).toContain("Checking…");
  expect(html).not.toMatch(/<input|<button|<form/);
});

it("numbers providers in the saved order with the primary first and offers move controls", () => {
  const setup = snapshot.agentSetup;
  if (!setup) throw new Error("Missing setup");
  const three = {
    ...snapshot,
    agentSetup: { ...setup, enabled: ["claude", "codex", "droid"] },
  } as Snapshot;
  const html = renderToStaticMarkup(
    <ProvidersPage snapshot={three} api={api} management={management} />,
  );
  expect(html).toMatch(/<ol\b[^>]*aria-label="Connected providers"/);
  expect(html).toContain("position 1 is the primary");
  const rows = [...html.matchAll(/<li\b[^>]*>(.*?)<\/li>/gs)].map((match) => match[1] ?? "");
  expect(rows.map((value) => /provider-position[^>]*>(\d+)\./.exec(value)?.[1])).toEqual([
    "1",
    "2",
    "3",
  ]);
  expect(rows[0]).toContain("<h2>claude (Primary)</h2>");
  for (const [index, name] of ["claude", "codex", "droid"].entries()) {
    const value = rows[index] ?? "";
    expect(value).toContain(`aria-label="Reorder ${name}, position ${index + 1} of 3"`);
    expect(value).toMatch(/draggable="true"/);
    const button = (label: string) =>
      new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`).exec(value)?.[0] ?? "";
    // Move up is disabled on the first row and Move down on the last.
    expect(button(`Move ${name} up`).includes('disabled=""')).toBe(index === 0);
    expect(button(`Move ${name} down`).includes('disabled=""')).toBe(index === 2);
  }
  const blocked = renderToStaticMarkup(
    <ProvidersPage
      snapshot={
        {
          ...three,
          agentSetup: { ...three.agentSetup, management: { blockedReason: "Finish active work" } },
        } as Snapshot
      }
      api={api}
      management={management}
    />,
  );
  expect(blocked.match(/<button[^>]*aria-label="Move \w+ (up|down)"[^>]*>/g)).toHaveLength(6);
  for (const control of blocked.match(/<button[^>]*aria-label="Move \w+ (up|down)"[^>]*>/g) ?? [])
    expect(control).toContain('disabled=""');
  expect(blocked).not.toMatch(/draggable="true"/);
});
