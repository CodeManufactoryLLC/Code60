import { type EffectCallback, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthSnapshot } from "../bridge/index.js";
import { backendConnectionMessage } from "./browser-client.js";
import { ErrorNotice } from "./error-notice.js";
import { HealthCheckPage } from "./health-check.js";

const hooks = vi.hoisted(() => ({
  effects: [] as EffectCallback[],
  deps: [] as (readonly unknown[] | undefined)[],
  states: [] as unknown[],
  setters: [] as ReturnType<typeof vi.fn>[],
  index: 0,
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: EffectCallback, deps?: readonly unknown[]) => {
    hooks.effects.push(effect);
    hooks.deps.push(deps);
  },
  useState: (initial: unknown) => {
    const slot = hooks.index++;
    const value =
      slot in hooks.states
        ? hooks.states[slot]
        : typeof initial === "function"
          ? (initial as () => unknown)()
          : initial;
    const setter = vi.fn((next: unknown) => {
      hooks.states[slot] =
        typeof next === "function"
          ? (next as (prev: unknown) => unknown)(hooks.states[slot])
          : next;
    });
    hooks.setters[slot] = setter;
    return [value, setter];
  },
  useRef: (initial: unknown) => ({ current: initial }),
  useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  useMemo: <T,>(fn: () => T) => fn(),
  useId: () => "health-id",
}));

type Element = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
/** Every element in a rendered tree, in document order, without invoking child components. */
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Element["props"]>(node)) return [];
  return [node, ...elements(node.props.children)];
}

const copy = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("./browser-platform.js", async (original) => ({
  ...(await original<typeof import("./browser-platform.js")>()),
  copyText: copy,
}));

const sampleSnapshot: HealthSnapshot = {
  revision: 2,
  generatedAt: "2026-11-25T14:00:00.000Z",
  runningCount: 0,
  environment: {
    collectedAt: "2026-11-25T14:00:00.000Z",
    platform: "darwin",
    osName: "macOS (Darwin 24.1.0)",
    osRelease: "24.1.0",
    arch: "arm64",
    cpuModel: "Apple M3",
    cpuCores: 8,
    totalMemoryBytes: 16 * 1024 ** 3,
    freeMemoryBytes: 6 * 1024 ** 3,
    uptimeSeconds: 7200,
    timeZone: "America/Denver",
    localTimeIso: "2026-11-25T14:00:00.000Z",
    code60Version: "0.4.1",
    nodeVersion: "24.22.0",
    installMode: "managed",
    acpProtocol: "1",
    mcpProtocol: "2025-03-26",
    databaseSchema: "5",
    runRecordFormat: "1",
    embeddingModelId: "jinaai/jina-embeddings-v2-base-code",
    onnxRuntime: "onnxruntime-node 1.30.0 (cpu)",
    shell: "/bin/zsh",
    pathRecovered: true,
    databaseConnected: true,
    openProjectCount: 1,
    activeWorkerCount: 0,
    webServerEnabled: false,
    requirePairing: false,
    host: {
      hostname: "dev-box.local",
      localAddresses: [
        { interfaceName: "en0", family: "IPv4", address: "192.168.1.55", primary: true },
      ],
      primaryPrivateIPv4: "192.168.1.55",
      proxyConfigured: true,
      proxySummary: "proxy.corp:8080",
      backendOrigin: "http://127.0.0.1:43210",
      stateRoot: "/Users/dev/.local/state/code60",
      databaseLabel: "default.sqlite",
    },
  },
  checks: [
    {
      id: "backend-connection",
      group: "services",
      title: "Backend server connection",
      question: "Is Code60 connected to the backend server?",
      mode: "passive",
      status: "healthy",
      summary: "Connected to Code60 backend (PID 100).",
      hostDetail: "Origin http://127.0.0.1:43210",
      checkedAt: "2026-11-25T14:00:00.000Z",
      durationMs: 4,
      running: false,
      deepLink: { kind: "page", id: "system-manager", label: "Services" },
    },
    {
      id: "backend-version",
      group: "services",
      title: "Backend version compatibility",
      question: "Does the backend service have a compatible version?",
      mode: "passive",
      status: "healthy",
      summary: "Backend 0.4.1.",
      checkedAt: "2026-11-25T14:00:00.000Z",
      running: false,
    },
    {
      id: "providers-authenticated",
      group: "providers",
      title: "Authenticated providers",
      question: "Which providers are authenticated?",
      mode: "active",
      status: "not_checked",
      summary: "Run an active probe to test live authentication.",
      checkedAt: null,
      running: false,
      targets: [
        {
          id: "claude",
          label: "Claude (Primary)",
          status: "warning",
          summary: "Needs login.",
          detail: "Run claude login.",
          checkedAt: "2026-11-25T14:00:00.000Z",
          durationMs: 120,
          running: false,
          canRun: true,
          runLabel: "Test auth",
        },
        {
          id: "codex",
          label: "Codex",
          status: "running",
          summary: "Probing ACP…",
          checkedAt: null,
          running: true,
          canRun: true,
          runLabel: "Test auth",
        },
      ],
    },
    {
      id: "disk-space",
      group: "storage",
      title: "Machine disk space",
      question: "How much disk space does this machine have?",
      mode: "passive",
      status: "error",
      summary: "1.50 GiB free of 100 GiB (2%).",
      detail: "Below 2 GiB floor.",
      checkedAt: "2026-11-25T14:00:00.000Z",
      running: false,
      targets: [
        {
          id: "state",
          label: "Code60 state & home",
          status: "error",
          summary: "1.50 GiB free of 100 GiB (2%)",
          checkedAt: "2026-11-25T14:00:00.000Z",
          running: false,
          canRun: true,
          metrics: { freePercent: 2 },
        },
      ],
    },
  ],
};

beforeEach(() => {
  hooks.effects = [];
  hooks.deps = [];
  hooks.states = [];
  hooks.setters = [];
  hooks.index = 0;
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", {
    onLine: true,
    clipboard: { writeText: vi.fn(async () => {}) },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HealthCheckPage lifecycle", () => {
  it("renders Carbon IconIndicator, expandable DataTable, progress bar, expanded targets, Environment StructuredList and deep links", () => {
    hooks.states = [
      sampleSnapshot,
      "",
      false,
      false,
      "",
      true,
      "2026-11-25T14:00:00.000Z",
      0,
      "",
      "all",
      "all",
      ["providers-authenticated", "disk-space"],
    ];
    const element = HealthCheckPage({
      api: {
        healthCheck: async () => sampleSnapshot,
        onHealthChanged: () => () => {},
      },
      active: true,
      clientVersion: "0.4.0",
      onNavigate: vi.fn(),
      onDebug: vi.fn(),
    });
    const html = renderToStaticMarkup(element);
    // Failing rows offer the Debugger; healthy rows do not.
    expect(html).toContain('aria-label="Debug Machine disk space"');
    expect(html).not.toContain('aria-label="Debug Backend server connection"');
    // The bar shows only while checks run; the issue count shows only when above zero.
    expect(html).not.toContain("health-segmented-progress");
    expect(html).not.toContain("3 of 4");
    expect(html).toContain("Last completed:");
    expect(html).toMatch(/\d+ issues?</);
    expect(html).not.toContain("Health status breakdown");
    expect(html).toContain("cds--icon-indicator");
    expect(html).toContain("cds--data-table");
    expect(html).toContain("cds--structured-list");
    expect(html).toContain("cds--tabs");
    expect(html).toContain("cds--progress-bar");
    expect(html).toContain(
      "This page is from Code60 0.4.0, but the backend runs Code60 0.4.1. Reload the page.",
    );
    expect(html).toContain("Claude (Primary)");
    expect(html).toContain("Test auth");
    expect(html).toContain("Code60 state &amp; home");
    expect(html).toContain("health-target-meter");
    expect(html).toContain('aria-valuenow="2"');
    expect(html).toContain("available disk space");
    expect(html).toContain("Services");
    expect(html).toContain("macOS (Darwin 24.1.0)");
    expect(html).toContain("192.168.1.55");
    expect(html).toContain("en0");
    expect(html).toContain("dev-box.local");
  });

  it("loads the cached snapshot on activation without auto-running checks or emitting a toast, receives pushed updates, and cancels on cleanup", async () => {
    hooks.states = [undefined, "", false, false, "", true, null, 0, "", "all", "all", []];
    let pushed: ((snapshot: HealthSnapshot) => void) | undefined;
    const off = vi.fn();
    const healthCheck = vi.fn(async () => sampleSnapshot);
    const onNotify = vi.fn();
    HealthCheckPage({
      api: {
        healthCheck,
        onHealthChanged: (listener) => {
          pushed = listener;
          return off;
        },
      },
      active: true,
      clientVersion: "0.4.1",
      onNotify,
    });
    const cleanups = hooks.effects.map((effect) => effect());
    await vi.waitFor(() => expect(healthCheck).toHaveBeenCalledWith({ action: "snapshot" }));
    expect(healthCheck).not.toHaveBeenCalledWith(expect.objectContaining({ action: "run" }));
    expect(hooks.setters[0]).toHaveBeenCalledWith(sampleSnapshot);
    expect(onNotify).not.toHaveBeenCalled();
    pushed?.({ ...sampleSnapshot, revision: 9 });
    expect(hooks.setters[0]).toHaveBeenCalledWith(expect.objectContaining({ revision: 9 }));

    for (const cleanup of cleanups.reverse()) if (typeof cleanup === "function") cleanup();
    expect(off).toHaveBeenCalled();
    expect(healthCheck).toHaveBeenCalledWith({ action: "cancel" });
  });

  it("drops a run's completion once the page was left and the run cancelled (#685 O)", async () => {
    hooks.states = [sampleSnapshot, "", false, false, "", true, null, 0, "", "all", "all", []];
    let finishRun: (snapshot: HealthSnapshot) => void = () => {};
    const healthCheck = vi.fn(async (request: { action: string }) =>
      request.action === "run"
        ? new Promise<HealthSnapshot>((resolve) => {
            finishRun = resolve;
          })
        : sampleSnapshot,
    );
    const onNotify = vi.fn();
    const api = { healthCheck, onHealthChanged: () => () => {} };
    const tree = HealthCheckPage({ api, active: true, onNotify });
    const cleanups = hooks.effects.map((effect) => effect());
    const header = elements(tree).find((node) => node.props.primaryAction)?.props as {
      primaryAction: { run(): void };
    };
    header.primaryAction.run();
    await vi.waitFor(() =>
      expect(healthCheck).toHaveBeenCalledWith(expect.objectContaining({ action: "run" })),
    );

    // Leaving the page (still mounted) cancels the run; its late answer must not report a
    // completed run. Only the effect keyed on `active` and `api` cleans up: the page stays
    // mounted, so the mount effect (which marks it unmounted) must not run its cleanup.
    const leave = cleanups.find((_, index) => hooks.deps[index]?.includes(api));
    if (typeof leave === "function") leave();
    expect(healthCheck).toHaveBeenCalledWith({ action: "cancel" });
    finishRun(sampleSnapshot);
    await vi.waitFor(() => expect(hooks.setters[0]).toHaveBeenCalled());
    await Promise.resolve();
    expect(onNotify).not.toHaveBeenCalled();
    expect(hooks.setters[6]).not.toHaveBeenCalled();
  });

  it("copies the report through the shared copy helper (#685 O)", async () => {
    hooks.states = [sampleSnapshot, "", false, false, "", true, null, 0, "", "all", "all", []];
    vi.stubGlobal("navigator", { onLine: true });
    copy.mockClear();
    const tree = HealthCheckPage({
      api: { healthCheck: async () => sampleSnapshot, onHealthChanged: () => () => {} },
      active: true,
    });
    const header = elements(tree).find((node) => Array.isArray(node.props.actions))?.props as {
      actions: { id: string; run(): void }[];
    };
    header.actions.find((action) => action.id === "health-check-copy")?.run();
    await vi.waitFor(() => expect(copy).toHaveBeenCalledWith(expect.stringContaining("Code60")));
    await vi.waitFor(() =>
      expect(hooks.setters[4]).toHaveBeenCalledWith("Redacted health report copied."),
    );
  });

  it("renders disconnected fallback banner and retry control when backend is unreachable", () => {
    hooks.states = [
      sampleSnapshot,
      "Backend unreachable",
      true,
      false,
      "",
      true,
      null,
      0,
      "",
      "all",
      "all",
      [],
    ];
    const element = HealthCheckPage({
      api: {
        healthCheck: async () => {
          throw new Error("Connection refused");
        },
        onHealthChanged: () => () => {},
      },
      active: true,
      clientVersion: "0.4.1",
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain("Disconnected from the Code60 backend server.");
    expect(html).toContain("Could not reach the Code60 backend.");
    expect(html).toContain(">Retry<");
    // One report of the lost connection: the notice.
    expect(html).not.toContain("Cannot reach Code60 backend server.");
    expect(html.match(/Could not reach the Code60 backend\./g)).toHaveLength(1);
  });

  it("does not call a failed check a lost connection while the backend still answers", () => {
    hooks.states = [
      sampleSnapshot,
      "Could not read the provider list.",
      false,
      false,
      "",
      true,
      null,
      0,
      "",
      "all",
      "all",
      [],
    ];
    const html = renderToStaticMarkup(
      HealthCheckPage({
        api: { healthCheck: async () => sampleSnapshot, onHealthChanged: () => () => {} },
        active: true,
        clientVersion: "0.4.1",
      }),
    );
    expect(html).toContain("Could not complete the health check.");
    expect(html).toContain("Could not read the provider list.");
    expect(html).not.toContain("Could not reach the Code60 backend.");
  });

  it.each([
    ["Could not read the provider list.", false],
    [backendConnectionMessage, true],
  ])(
    "tells a failed check (%s) from a lost connection and retries the failed request",
    async (message, lost) => {
      hooks.states = [undefined, "", false, false, "", true, null, 0, "", "all", "all", []];
      const healthCheck = vi.fn(async () => {
        throw new Error(message);
      });
      const api = { healthCheck, onHealthChanged: () => () => {} };
      HealthCheckPage({ api, active: true, clientVersion: "0.4.1" });
      for (const effect of hooks.effects) effect();
      await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenCalledWith(message));
      expect(hooks.setters[2]).toHaveBeenLastCalledWith(lost);

      hooks.index = 0;
      hooks.effects = [];
      hooks.deps = [];
      const tree = HealthCheckPage({ api, active: true, clientVersion: "0.4.1" });
      const notice = (function find(node: unknown): { props: Record<string, unknown> } | undefined {
        if (Array.isArray(node)) return node.map(find).find(Boolean);
        if (!node || typeof node !== "object" || !("props" in node)) return undefined;
        const element = node as { type: unknown; props: Record<string, unknown> };
        return element.type === ErrorNotice ? element : find(element.props.children);
      })(tree);
      if (!notice) throw new Error("No error notice");
      expect(notice.props.title).toBe(
        lost ? "Could not reach the Code60 backend." : "Could not complete the health check.",
      );
      (notice.props.action as { onClick(): void }).onClick();
      await vi.waitFor(() => expect(healthCheck).toHaveBeenCalledTimes(2));
      expect(healthCheck).toHaveBeenLastCalledWith({ action: "snapshot" });
    },
  );
});
