import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import {
  type AssistantMessage,
  calculateCost,
  createAssistantMessageEventStream,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { getApiProvider, registerFauxProvider } from "@earendil-works/pi-ai/compat";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createCode60Agent } from "../../src/commuter/agent.js";
import type { PermissionPolicy } from "../../src/commuter/session.js";

export interface HarnessOptions {
  /** Save pi's real session files, under the harness's own private agent folder. */
  diskSessions?: boolean;
  permissionPolicy?: PermissionPolicy;
  /** Answer for permission requests: an optionId, or "cancel". */
  permission?: string;
  clientCapabilities?: acp.ClientCapabilities;
  tokensPerSecond?: number;
  contextWindow?: number;
  /** pi settings for the session (for example compaction tuning). */
  settings?: Record<string, unknown>;
  /** Environment the agent takes its OpenRouter key from. Default: the test process's own. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Runs a real Code60 agent (real pi session) against pi's fake model provider and an
 * in-memory ACP client. No API key or network access is used.
 */
export async function createHarness(opts: HarnessOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "code60-test-"));
  const faux = registerFauxProvider({
    provider: `faux-${Math.random().toString(36).slice(2, 8)}`,
    models: [
      {
        id: "faux-1",
        name: "Faux One",
        reasoning: true,
        cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
        contextWindow: opts.contextWindow ?? 200_000,
        maxTokens: 8192,
      },
      {
        id: "faux-free",
        name: "Faux Free",
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 100_000,
      },
    ],
    ...(opts.tokensPerSecond === undefined ? {} : { tokensPerSecond: opts.tokensPerSecond }),
  });
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const model = faux.getModel();
  // The faux provider reports zero cost. Real providers price each message with pi-ai's
  // calculateCost, so do the same here to exercise cost tracking end to end.
  const base = getApiProvider(model.api)!;
  const price = (m: AssistantMessage) => {
    const catalog = faux.getModel(m.model);
    if (catalog) m.usage.cost = calculateCost(catalog, m.usage);
  };
  const pricedStream = (m: any, context: any, options: any) => {
    const inner = base.streamSimple(m, context, options);
    const outer = createAssistantMessageEventStream();
    void (async () => {
      for await (const event of inner) {
        if (event.type === "done") price(event.message);
        if (event.type === "error") price(event.error);
        outer.push(event);
      }
      outer.end(await inner.result());
    })();
    return outer;
  };
  modelRuntime.registerProvider(model.provider, {
    baseUrl: model.baseUrl,
    api: model.api,
    streamSimple: pricedStream,
    models: faux.models.map((m) => ({
      id: m.id,
      name: m.name,
      api: m.api,
      reasoning: m.reasoning,
      input: m.input,
      cost: m.cost,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      baseUrl: m.baseUrl,
    })),
  });
  await modelRuntime.setRuntimeApiKey(model.provider, "faux-key");

  const agentApp = createCode60Agent({
    agentDir: join(dir, "agent"),
    modelRuntime,
    model: modelRuntime.getModel(model.provider, model.id),
    settings: () => SettingsManager.inMemory((opts.settings ?? {}) as never),
    inMemorySessions: !opts.diskSessions,
    permissionPolicy: opts.permissionPolicy ?? "auto",
    ...(opts.env ? { env: opts.env } : {}),
    resourceLoader: {
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      noExtensions: true,
    },
  });

  const updates: acp.SessionNotification[] = [];
  const extNotifications: Array<{ method: string; params: Record<string, unknown> }> = [];
  const permissionRequests: acp.RequestPermissionRequest[] = [];

  const clientApp = acp
    .client({ name: "test-client" })
    .onNotification("session/update", (ctx) => {
      updates.push(ctx.params);
    })
    .onRequest("session/request_permission", (ctx) => {
      permissionRequests.push(ctx.params);
      const answer = opts.permission ?? "allow";
      return answer === "cancel"
        ? { outcome: { outcome: "cancelled" } }
        : { outcome: { outcome: "selected", optionId: answer } };
    })
    .onNotification("*", (ctx) => {
      if (ctx.method.startsWith("_code60/"))
        extNotifications.push({
          method: ctx.method,
          params: ctx.params as Record<string, unknown>,
        });
    });

  const conn = clientApp.connect(agentApp);
  const agent = conn.agent;
  const init = await agent.request("initialize", {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientCapabilities: opts.clientCapabilities ?? {},
  });
  const created = await agent.request("session/new", { cwd: dir, mcpServers: [] });
  const sessionId = created.sessionId;
  await tick();

  const prompt = (text: string) =>
    agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
  const ext = <R = any>(method: string, params: Record<string, unknown> = {}) =>
    agent.request<R>(`_code60/${method}`, { sessionId, ...params });
  const ofType = <T extends acp.SessionUpdate["sessionUpdate"]>(type: T) =>
    updates
      .map((u) => u.update)
      .filter(
        (u): u is Extract<acp.SessionUpdate, { sessionUpdate: T }> => u.sessionUpdate === type,
      );
  const agentText = () =>
    ofType("agent_message_chunk")
      .map((u) => (u.content.type === "text" ? u.content.text : ""))
      .join("");

  return {
    dir,
    faux,
    model,
    modelRuntime,
    agentApp,
    agent,
    init,
    created,
    sessionId,
    updates,
    extNotifications,
    permissionRequests,
    prompt,
    ext,
    ofType,
    agentText,
    async cleanup() {
      await agentApp.shutdown();
      conn.close();
      faux.unregister();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;

/** Let queued notifications drain. */
export function tick(ms = 20): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
