import { randomUUID } from "node:crypto";
import {
  CAMPAIGN_HOME_REFUSALS,
  CAMPAIGN_HOME_RESULTS,
  CAMPAIGN_HOME_SERVER_NAME,
  CAMPAIGN_HOME_TOOL_NAME,
  type CampaignHomeChat,
  type CampaignHomeRequest,
  MCP_CAMPAIGN_HOME_TOOL_DEFINITIONS,
  parseCampaignHomeArgs,
  parseCampaignHomeClaim,
} from "../bridge/index.js";
import type { SessionResourceFactory } from "../core/index.js";
import type { McpRuntimePorts } from "./mcp-runtime.js";

/** How long an open waits for the page before it says the tab could not be shown. */
const CAMPAIGN_HOME_WAIT_MS = 10_000;

/** The campaign chat an open is for, as Code60 knows it from the calling session. */
export interface CampaignHomeTarget {
  campaign: string;
  chat: CampaignHomeChat;
}

export interface CampaignHomeTabsPorts {
  /** Whether Code60 knows the campaign and has it archived; undefined for one it does not know. */
  state(campaign: string): "active" | "archived" | undefined;
  /** The waiting requests changed, so the page is told. */
  changed(): void;
  /** Calls `expire` when the wait for a page is over, and gives a way to call that off. */
  wait?(expire: () => void): () => void;
  /** The broker that offers a session a tool server; absent where there is none. */
  expose?(): McpRuntimePorts["expose"] | undefined;
}

interface Waiting {
  request: CampaignHomeRequest;
  finish(result: string): void;
}

function waitForPage(expire: () => void): () => void {
  const timer = setTimeout(expire, CAMPAIGN_HOME_WAIT_MS);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * Agents' requests to open the Campaign Home tab in the Chat Sidecar of their own chats. Sidecar
 * tabs live in the page, so an open is a request the page takes: Code60 publishes it with the app
 * summary, and the page claims it before it adds the tab. A request no page claims in time is
 * withdrawn, so a refused or failed open never changes a tab.
 */
export class CampaignHomeTabs {
  private readonly waiting = new Map<string, Waiting>();

  constructor(private readonly ports: CampaignHomeTabsPorts) {}

  /** The opens that wait for the page, oldest first. */
  requests(): CampaignHomeRequest[] {
    return [...this.waiting.values()].map(({ request }) => ({ ...request }));
  }

  /**
   * Asks the page to open the tab of `target`'s chat and says what happened. Refuses a chat of no
   * campaign, an archived campaign and any input. When `cancelled` fires (the call was cancelled,
   * or its session ended) the request is withdrawn, so no page can take it afterwards.
   */
  async open(
    target: CampaignHomeTarget | undefined,
    args: unknown,
    cancelled?: AbortSignal,
  ): Promise<string> {
    parseCampaignHomeArgs(args);
    const state = target && this.ports.state(target.campaign);
    if (!target || !state) throw new Error(CAMPAIGN_HOME_REFUSALS.none);
    if (state === "archived") throw new Error(CAMPAIGN_HOME_REFUSALS.archived);
    if (cancelled?.aborted) return CAMPAIGN_HOME_RESULTS.unshown;
    const request: CampaignHomeRequest = { id: randomUUID(), ...target };
    const result = new Promise<string>((resolve) => {
      const withdraw = () => this.waiting.get(request.id)?.finish(CAMPAIGN_HOME_RESULTS.unshown);
      const stop = (this.ports.wait ?? waitForPage)(withdraw);
      cancelled?.addEventListener("abort", withdraw, { once: true });
      this.waiting.set(request.id, {
        request,
        finish: (text) => {
          stop();
          cancelled?.removeEventListener("abort", withdraw);
          this.waiting.delete(request.id);
          resolve(text);
          this.ports.changed();
        },
      });
    });
    this.ports.changed();
    return result;
  }

  /**
   * The page takes a request before it adds the tab. False when the request no longer stands, so
   * the page then changes nothing.
   */
  claim(input: unknown): boolean {
    const { id, already } = parseCampaignHomeClaim(input);
    const waiting = this.waiting.get(id);
    if (!waiting) return false;
    waiting.finish(already ? CAMPAIGN_HOME_RESULTS.already : CAMPAIGN_HOME_RESULTS.opened);
    return true;
  }

  /**
   * The one-tool server for a campaign's subagents, which have no other Code60 tool server. A run
   * `target` knows no campaign for is offered nothing. The campaign and the chat are read again at
   * each call from the run Code60 started, never from the call.
   */
  resources(
    target: (runId: string) => CampaignHomeTarget | undefined,
  ): SessionResourceFactory | undefined {
    const expose = this.ports.expose?.();
    if (!expose) return undefined;
    const tools = MCP_CAMPAIGN_HOME_TOOL_DEFINITIONS.map(
      ({ name, title, description, inputSchema, readOnly, destructive }) => ({
        name,
        title,
        description,
        inputSchema,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: destructive,
          idempotentHint: true,
          openWorldHint: false,
        },
      }),
    );
    return async ({ runId }) => {
      if (!target(runId)) return { servers: [], beginTurn() {}, endTurn() {}, async close() {} };
      // Ends with the session, so an open that still waits then is withdrawn.
      const ended = new AbortController();
      const exposed = await expose({
        id: CAMPAIGN_HOME_SERVER_NAME,
        owner: randomUUID(),
        tools,
        call: async (name, args, signal) => {
          try {
            if (name !== CAMPAIGN_HOME_TOOL_NAME) throw new Error(`Unknown tool ${name}.`);
            const cancelled = AbortSignal.any([signal, ended.signal]);
            const text = await this.open(target(runId), args, cancelled);
            return { content: [{ type: "text", text }], isError: false };
          } catch (error) {
            const text = error instanceof Error ? error.message : "Could not open Campaign Home.";
            return { content: [{ type: "text", text }], isError: true };
          }
        },
      });
      return {
        servers: [exposed.descriptor],
        beginTurn() {},
        endTurn() {},
        close: () => {
          ended.abort();
          return exposed.revoke();
        },
      };
    };
  }
}
