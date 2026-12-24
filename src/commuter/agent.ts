import { isAbsolute } from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import type { Api, ImageContent, Model } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { availableCommands, parseCommand } from "./commands.js";
import { acpMcpServersExtension, hasCode60ScriptServer, stableToolOrderExtension } from "./mcp.js";
import { permissionExtension } from "./permissions.js";
import { PrivateImages } from "./private-images.js";
import {
  AuthError,
  type ClientFeatures,
  Code60Session,
  ControlError,
  type PermissionPolicy,
} from "./session.js";
import { sessionDirectoryFor } from "./session-directory.js";
import { withoutSharedHomeSkills } from "./shared-skills.js";
import { VERSION } from "./version.js";

/** Model for new sessions when only an OpenRouter key is configured and `CODE60_MODEL` is unset. */
const DEFAULT_OPENROUTER_MODEL = "openrouter/anthropic/claude-haiku-5.5";
const OPENROUTER_PROVIDER = "openrouter";
const OPENROUTER_KEY_ENV = "OPENROUTER_API_KEY";

/**
 * Take the OpenRouter key out of this process's environment. pi's shell tool and stdio MCP
 * transport copy the environment into what they start, so the key must be gone before any tool,
 * extension or MCP server runs; the model runtime then holds it in memory.
 */
function takeOpenRouterKey(env: NodeJS.ProcessEnv): string | null {
  if (!(OPENROUTER_KEY_ENV in env)) return null;
  const key = env[OPENROUTER_KEY_ENV]?.trim() || null;
  delete env[OPENROUTER_KEY_ENV];
  return key;
}

type DefaultResourceLoaderOptions = ConstructorParameters<typeof DefaultResourceLoader>[0];

export interface Code60Options {
  /** pi's agent directory (credentials, settings, sessions). Default: pi's `~/.pi/agent`. */
  agentDir?: string;
  /** Shared model and credential runtime. Default: `ModelRuntime.create()` (your own keys). */
  modelRuntime?: ModelRuntime;
  /** Model for new sessions. Default: `CODE60_MODEL` ("provider/id"), then the OpenRouter default when `OPENROUTER_API_KEY` is set, then pi's configured default. */
  model?: Model<Api> | undefined;
  /** Settings per working directory. Default: pi's file-backed settings. */
  settings?: (cwd: string) => SettingsManager;
  /** Keep sessions in memory only (no session files). Used by tests. */
  inMemorySessions?: boolean;
  /** Extra options for pi's resource loader (skills, prompt templates, context files). */
  resourceLoader?: Partial<
    Omit<DefaultResourceLoaderOptions, "cwd" | "agentDir" | "settingsManager">
  >;
  /** Append one JSONL line per model call. Default: `CODE60_USAGE_LOG`. */
  ledgerPath?: string;
  /** Initial permission policy. Default: `CODE60_PERMISSIONS` or "ask". */
  permissionPolicy?: PermissionPolicy;
  /** Environment the OpenRouter key is taken from (and removed from). Default: `process.env`. */
  env?: NodeJS.ProcessEnv;
}

const parse = <T>(): acp.ParamsParser<T> => ({ parse: (p) => (p ?? {}) as T });

/** Convert ACP prompt blocks into pi's text + images. */
function convertPrompt(blocks: acp.ContentBlock[]): {
  text: string;
  images: ImageContent[];
} {
  const parts: string[] = [];
  const images: ImageContent[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "text":
        parts.push(block.text);
        break;
      case "image":
        images.push({ type: "image", data: block.data, mimeType: block.mimeType });
        break;
      case "resource_link":
        parts.push(`[@${block.name}](${block.uri})`);
        break;
      case "resource": {
        const r = block.resource as { uri: string; text?: string };
        if (typeof r.text === "string")
          parts.push(`\n<context uri="${r.uri}">\n${r.text}\n</context>\n`);
        else parts.push(`[@${r.uri}](${r.uri})`);
        break;
      }
      default:
        break;
    }
  }
  return { text: parts.join(""), images };
}

/** The ACP agent app plus a graceful shutdown for signal handlers. */
export type Code60AgentApp = acp.AgentApp & {
  /** Cancel every running turn and dispose every session (closing MCP servers). */
  shutdown(): Promise<void>;
};

/** Map control and auth errors to JSON-RPC errors. */
function toRequestError(err: unknown, params: unknown): unknown {
  if (err instanceof AuthError) return acp.RequestError.authRequired(undefined, err.message);
  if (err instanceof ControlError) return acp.RequestError.invalidParams(params, err.message);
  return err;
}

/**
 * Build the Code60 ACP agent. Call `.connect(stream)` on the result to serve a client.
 */
export function createCode60Agent(options: Code60Options = {}): Code60AgentApp {
  const agentDir = options.agentDir ?? getAgentDir();
  const sessions = new Map<string, Code60Session>();
  let features: ClientFeatures = { compaction: false, notices: false, booleanConfig: false };
  // Before any session, tool or MCP server exists: nothing this agent starts inherits the key.
  const openRouterKey = takeOpenRouterKey(options.env ?? process.env);
  let runtimePromise: Promise<ModelRuntime> | undefined;
  const runtime = () =>
    (runtimePromise ??= (async () => {
      const rt = options.modelRuntime ?? (await ModelRuntime.create());
      // A runtime key lives only in this process's memory; pi never writes it to its auth file.
      if (openRouterKey) await rt.setRuntimeApiKey(OPENROUTER_PROVIDER, openRouterKey);
      return rt;
    })());
  const ledgerPath = options.ledgerPath ?? process.env.CODE60_USAGE_LOG ?? undefined;
  const envPolicy = process.env.CODE60_PERMISSIONS;
  const permissionPolicy: PermissionPolicy =
    options.permissionPolicy ?? (envPolicy === "auto" ? "auto" : "ask");

  function get(sessionId: string): Code60Session {
    const s = sessions.get(sessionId);
    if (!s) throw acp.RequestError.sessionNotFound(sessionId);
    return s;
  }

  async function resolveModel(rt: ModelRuntime): Promise<Model<Api> | undefined> {
    if (options.model) return options.model;
    const spec = process.env.CODE60_MODEL || (openRouterKey ? DEFAULT_OPENROUTER_MODEL : undefined);
    if (!spec) return undefined;
    const slash = spec.indexOf("/");
    const model = slash > 0 ? rt.getModel(spec.slice(0, slash), spec.slice(slash + 1)) : undefined;
    if (!model)
      console.error(`[code60] CODE60_MODEL "${spec}" not found; using pi's default model`);
    return model;
  }

  async function open(
    cwd: string,
    sessionManager: SessionManager,
    client: acp.AgentContext,
    mcpServers: readonly acp.McpServer[] = [],
  ): Promise<Code60Session> {
    if (!isAbsolute(cwd))
      throw acp.RequestError.invalidParams({ cwd }, `cwd must be an absolute path: ${cwd}`);
    const rt = await runtime();
    const settingsManager = options.settings
      ? options.settings(cwd)
      : SettingsManager.create(cwd, agentDir);
    let session: Code60Session | undefined;
    const images = new PrivateImages();
    const resourceLoader = new DefaultResourceLoader({
      ...options.resourceLoader,
      cwd,
      agentDir,
      settingsManager,
      // Never the cross-tool `~/.agents/skills` folder; a caller's own override still applies.
      skillsOverride: (loaded) => {
        const own = withoutSharedHomeSkills(loaded);
        return options.resourceLoader?.skillsOverride?.(own) ?? own;
      },
      extensionFactories: [
        // pi's MCP support (as in the pi CLI): servers from mcp.json and from the ACP client.
        // pi's own script tool is left out when Code60's script server is among them.
        ...(hasCode60ScriptServer(mcpServers)
          ? []
          : [
              {
                name: "code60-codemode",
                factory: createCodemodeExtension(),
                hidden: true,
                replaceable: true,
              },
            ]),
        {
          name: "code60-tool-search",
          factory: createToolSearchExtension(),
          hidden: true,
          replaceable: true,
        },
        {
          name: "code60-mcp",
          // No browser sign-in: Code60 runs headless. Servers that need OAuth stay disconnected.
          factory: createMcpExtension({
            openUrl: () =>
              console.error(
                "[code60] an MCP server requested an OAuth sign-in; not supported over ACP",
              ),
          }),
          hidden: true,
          replaceable: true,
        },
        {
          name: "code60-acp-mcp-servers",
          factory: acpMcpServersExtension(mcpServers),
          hidden: true,
        },
        ...(options.resourceLoader?.extensionFactories ?? []),
        { name: "code60-tool-order", factory: stableToolOrderExtension(), hidden: true },
        { name: "code60-permissions", factory: permissionExtension(() => session), hidden: true },
        { name: "code60-private-images", factory: images.extension, hidden: true },
      ],
    });
    await resourceLoader.reload();
    const { session: pi } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime: rt,
      ...(await resolveModel(rt).then((model) => (model ? { model } : {}))),
      settingsManager,
      sessionManager,
      resourceLoader,
    });
    // A resumed session's history already holds the images it was sent.
    for (const entry of pi.sessionManager.getEntries())
      if (entry.type === "message") images.remember(entry.message);
    session = new Code60Session(pi, client, features, { ledgerPath, permissionPolicy });
    sessions.set(session.id, session);
    try {
      await session.start();
    } catch (err) {
      await closeSession(session.id);
      throw err;
    }
    return session;
  }

  async function closeSession(sessionId: string): Promise<void> {
    const session = sessions.get(sessionId);
    sessions.delete(sessionId);
    try {
      await session?.dispose();
    } catch (err) {
      console.error(
        `[code60] failed to dispose session: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Find a live session or open a persisted one (session/resume and session/load). */
  async function reopen(
    sessionId: string,
    cwd: string,
    client: acp.AgentContext,
    mcpServers: readonly acp.McpServer[],
  ): Promise<Code60Session> {
    const live = sessions.get(sessionId);
    if (live) return live;
    const directory = sessionDirectoryFor(cwd, agentDir);
    const path = options.inMemorySessions
      ? undefined
      : SessionManager.findById(cwd, sessionId, directory);
    if (!path) throw acp.RequestError.sessionNotFound(sessionId);
    // Name the directory: without it pi puts sessions started from this one (/new, /fork) in its
    // default directory, which a long working directory cannot hold.
    return open(cwd, SessionManager.open(path, directory), client, mcpServers);
  }

  /** Send the command list and initial usage right after the session response. */
  function announce(session: Code60Session): void {
    setTimeout(() => {
      void session.send({
        sessionUpdate: "available_commands_update",
        availableCommands: availableCommands(),
      });
      void session.reportUsage();
    }, 0);
  }

  /** Register a `_code60/*` request handler that resolves the session and maps control errors. */
  function ext<P extends { sessionId: string }, R>(
    app: acp.AgentApp,
    method: string,
    handler: (session: Code60Session, params: P) => Promise<R> | R,
  ): void {
    app.onRequest(`_code60/${method}`, parse<P>(), async (ctx) => {
      const session = get(ctx.params.sessionId);
      try {
        return await handler(session, ctx.params);
      } catch (err) {
        throw toRequestError(err, ctx.params);
      }
    });
  }

  const app = acp
    .agent({ name: "code60-agent" })
    .onRequest("initialize", (ctx) => {
      const session = ctx.params.clientCapabilities?.session;
      features = {
        compaction: session?.compaction != null,
        notices: session?.notices != null,
        booleanConfig: session?.configOptions?.boolean != null,
      };
      return {
        protocolVersion: acp.PROTOCOL_VERSION,
        agentInfo: { name: "code60-agent", title: "Code60 Agent", version: VERSION },
        authMethods: [],
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, embeddedContext: true },
          // resume: reattach without replaying the transcript (preferred); load: replay (fallback).
          sessionCapabilities: { list: {}, close: {}, resume: {} },
          // stdio is always supported. pi speaks streamable HTTP but not the legacy SSE transport.
          mcpCapabilities: { http: true, sse: false },
          _meta: {
            code60: {
              extMethods: EXT_METHODS,
              extNotifications: ["_code60/usage", "_code60/compaction"],
            },
          },
        },
      };
    })
    .onRequest("authenticate", () => ({}))
    .onRequest("session/new", async (ctx) => {
      const cwd = ctx.params.cwd;
      const sm = options.inMemorySessions
        ? SessionManager.inMemory(cwd)
        : SessionManager.create(cwd, sessionDirectoryFor(cwd, agentDir));
      const session = await open(cwd, sm, ctx.client, ctx.params.mcpServers ?? []);
      try {
        await session.ensureAuthenticated();
      } catch (err) {
        await closeSession(session.id);
        throw toRequestError(err, ctx.params);
      }
      announce(session);
      return { sessionId: session.id, configOptions: await session.configOptions() };
    })
    .onRequest("session/resume", async (ctx) => {
      const { sessionId, cwd } = ctx.params;
      const session = await reopen(sessionId, cwd, ctx.client, ctx.params.mcpServers ?? []);
      announce(session);
      return { configOptions: await session.configOptions() };
    })
    .onRequest("session/load", async (ctx) => {
      const { sessionId, cwd } = ctx.params;
      const session = await reopen(sessionId, cwd, ctx.client, ctx.params.mcpServers ?? []);
      await session.replayHistory();
      await session.flush();
      announce(session);
      return { configOptions: await session.configOptions() };
    })
    .onRequest("session/list", async (ctx) => {
      if (options.inMemorySessions) {
        return {
          sessions: [...sessions.values()].map((s) => ({
            sessionId: s.id,
            cwd: s.cwd,
            title: s.pi.sessionName ?? null,
          })),
        };
      }
      const cwd = ctx.params.cwd ?? undefined;
      const infos = cwd
        ? await SessionManager.list(cwd, sessionDirectoryFor(cwd, agentDir))
        : await SessionManager.listAll();
      return {
        sessions: infos.map((i) => ({
          sessionId: i.id,
          cwd: i.cwd,
          title: i.name ?? (i.firstMessage ? i.firstMessage.slice(0, 80) : null),
          updatedAt: i.modified.toISOString(),
        })),
      };
    })
    .onRequest("session/close", async (ctx) => {
      const session = sessions.get(ctx.params.sessionId);
      if (session) {
        await session.cancel().catch(() => {});
        await closeSession(session.id);
      }
      return {};
    })
    .onRequest("session/set_config_option", async (ctx) => {
      const session = get(ctx.params.sessionId);
      try {
        return {
          configOptions: await session.setConfigOption(ctx.params.configId, ctx.params.value),
        };
      } catch (err) {
        throw toRequestError(err, ctx.params);
      }
    })
    .onRequest("session/prompt", async (ctx) => {
      const session = get(ctx.params.sessionId);
      const { text, images } = convertPrompt(ctx.params.prompt);
      const cmd = images.length === 0 ? parseCommand(text) : undefined;
      if (cmd) {
        let reply: string;
        try {
          reply = await cmd.command.run(session, cmd.args);
        } catch (err) {
          reply = `/${cmd.command.name} failed: ${err instanceof Error ? err.message : String(err)}`;
        }
        await session.say(reply);
        await session.flush();
        return { stopReason: "end_turn", _meta: { code60: { command: cmd.command.name } } };
      }
      try {
        return await session.prompt(text, images);
      } catch (err) {
        throw toRequestError(err, ctx.params.sessionId);
      }
    })
    .onNotification("session/cancel", async (ctx) => {
      await sessions.get(ctx.params.sessionId)?.cancel();
    });

  // Programmatic control surface. Each method mirrors a slash command or config option.
  ext<{ sessionId: string; instructions?: string }, unknown>(app, "compact", (s, p) =>
    s.compact(p.instructions),
  );
  ext(app, "abort_compaction", (s) => ({ aborted: s.abortCompaction() }));
  ext<{ sessionId: string; enabled: boolean }, unknown>(app, "set_auto_compaction", (s, p) => {
    s.setAutoCompaction(!!p.enabled);
    return { enabled: s.pi.autoCompactionEnabled };
  });
  ext(app, "usage", (s) => s.usageSnapshot());
  ext(app, "stats", (s) => ({ stats: s.pi.getSessionStats(), usage: s.usageSnapshot() }));
  ext<
    {
      sessionId: string;
      maxSessionCostUsd?: number | null;
      warnContextPercent?: number | null;
      enforce?: boolean;
    },
    unknown
  >(app, "set_budget", (s, p) => s.setBudget(p));
  ext<{ sessionId: string; text: string }, unknown>(app, "steer", async (s, p) => ({
    result: await s.steer(p.text),
  }));
  ext<{ sessionId: string; text: string }, unknown>(app, "follow_up", async (s, p) => ({
    result: await s.followUp(p.text),
  }));
  ext(app, "list_models", async (s) => ({
    current: s.currentModelId() ?? null,
    models: await s.listModels(),
  }));
  ext<{ sessionId: string; model: string }, unknown>(app, "set_model", async (s, p) => ({
    model: await s.setModel(p.model),
  }));
  ext<{ sessionId: string; level: string }, unknown>(app, "set_thinking", (s, p) => ({
    level: s.setThinking(p.level),
  }));
  ext(app, "get_tools", (s) => s.tools());
  ext<{ sessionId: string; tools: string[] }, unknown>(app, "set_tools", (s, p) => ({
    active: s.setTools(p.tools ?? []),
  }));
  ext<{ sessionId: string; name: string }, unknown>(app, "set_name", (s, p) => {
    s.setName(p.name);
    return { name: s.pi.sessionName ?? null };
  });
  ext<{ sessionId: string; path?: string }, unknown>(app, "export_html", async (s, p) => ({
    path: await s.exportHtml(p.path),
  }));
  ext(app, "state", (s) => ({
    sessionId: s.id,
    cwd: s.cwd,
    model: s.currentModelId() ?? null,
    thinkingLevel: s.pi.thinkingLevel,
    isStreaming: s.pi.isStreaming,
    isCompacting: s.pi.isCompacting,
    autoCompaction: s.pi.autoCompactionEnabled,
    permissionPolicy: s.permissionPolicy,
    queueMode: s.queueMode,
    pending: { steering: s.pi.getSteeringMessages(), followUp: s.pi.getFollowUpMessages() },
    sessionFile: s.pi.sessionFile ?? null,
    name: s.pi.sessionName ?? null,
  }));

  async function shutdown(): Promise<void> {
    const all = [...sessions.values()];
    await Promise.allSettled(all.map((s) => s.cancel()));
    await Promise.allSettled(all.map((s) => closeSession(s.id)));
  }

  return Object.assign(app, { shutdown });
}

/** Every `_code60/*` request method, advertised in `initialize` under `_meta.code60.extMethods`. */
const EXT_METHODS = [
  "compact",
  "abort_compaction",
  "set_auto_compaction",
  "usage",
  "stats",
  "set_budget",
  "steer",
  "follow_up",
  "list_models",
  "set_model",
  "set_thinking",
  "get_tools",
  "set_tools",
  "set_name",
  "export_html",
  "state",
].map((m) => `_code60/${m}`);
