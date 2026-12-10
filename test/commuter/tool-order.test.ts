import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type FauxResponseStep, fauxAssistantMessage } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stableToolOrder } from "../../src/commuter/mcp.js";
import { PROCESS_CONDITION_WAIT_MS } from "../support/budgets.js";
import { createHarness } from "./harness.js";

const FIXTURE = join(import.meta.dirname, "fixtures", "slow-mcp.mjs");
const SERVERS = ["alpha", "bravo", "charlie", "delta"];

describe("tool order", () => {
  let h: Awaited<ReturnType<typeof createHarness>>;
  afterEach(() => h?.cleanup());

  /** Opens a session whose servers become ready in `order`; returns the tools the model is offered. */
  async function offered(label: string, order: readonly string[]): Promise<string[]> {
    const gate = (name: string) => join(h.dir, `${label}-${name}.gate`);
    const opening = h.agent.request("session/new", {
      cwd: h.dir,
      mcpServers: SERVERS.map((name) => ({
        name,
        command: process.execPath,
        args: [FIXTURE, `${name}_tool`, gate(name)],
        env: [],
      })),
    }) as Promise<{ sessionId: string }>;
    for (const name of order) {
      writeFileSync(gate(name), "");
      await vi.waitFor(() => expect(existsSync(`${gate(name)}.listed`)).toBe(true), {
        timeout: PROCESS_CONDITION_WAIT_MS,
      });
    }
    const { sessionId } = await opening;
    const seen: string[][] = [];
    const record: FauxResponseStep = (context) => {
      seen.push(
        context.messages.flatMap((message) =>
          ((message as { toolsAdded?: { name: string }[] }).toolsAdded ?? []).map(
            (tool) => tool.name,
          ),
        ),
      );
      return fauxAssistantMessage("ok");
    };
    h.faux.setResponses([record, record]);
    for (const text of ["hi", "again"])
      await h.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    // The second prompt declares nothing new: the list the first one declared still stands.
    expect(seen[1]).toEqual(seen[0]);
    const tools = seen[0] ?? [];
    await h.agent.request("session/close", { sessionId });
    for (const name of SERVERS) rmSync(gate(name), { force: true });
    return tools;
  }

  it("puts connector tools last in name order and leaves the agent's own tools in place", () => {
    expect(
      stableToolOrder(["read", "mcp__b__z", "bash", "mcp__a__y", "mcp__B__x", "mcp__a__b"]),
    ).toEqual(["read", "bash", "mcp__B__x", "mcp__a__b", "mcp__a__y", "mcp__b__z"]);
    expect(stableToolOrder([])).toEqual([]);
  });

  it(
    "offers the model the same tool list whatever order the servers connect in",
    async () => {
      h = await createHarness();
      const first = await offered("one", ["delta", "bravo", "alpha", "charlie"]);
      const second = await offered("two", ["charlie", "alpha", "delta", "bravo"]);
      // The provider caches a prompt up to the first difference, and the tool list comes first:
      // one tool out of place and the whole prompt is written again for the new session.
      expect(second).toEqual(first);
      const connectors = first.filter((name) => name.startsWith("mcp__"));
      expect(connectors).toEqual(SERVERS.map((name) => `mcp__${name}__${name}_tool`));
      // The agent's own tools keep their place ahead of the connectors'.
      expect(first.slice(-connectors.length)).toEqual(connectors);
    },
    PROCESS_CONDITION_WAIT_MS * 3,
  );
});
