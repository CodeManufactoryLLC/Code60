import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WorkflowRecord } from "../bridge/index.js";
import {
  MissionControlWorkflows,
  readFactoryItems,
  WorkflowRow,
} from "./mission-control-workflows.js";

const specId = "9d6c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
const factory = { kind: "factory", taskId: "t-1", specId, specRevision: 1 };
const handedBack = { choice: "leave", label: "Leave it for me" };

const record = (id: string, snapshot: object, extra: object = { origin: factory }) =>
  ({
    id,
    name: `Build ${id}`,
    createdAt: "2026-12-18T10:00:00.000Z",
    state: "started",
    definition: { tasks: [{ name: "Build" }] },
    ...extra,
    snapshot: {
      status: "completed",
      tasks: [{ index: 0, name: "Build", state: "accepted" }],
      ...snapshot,
    },
  }) as unknown as WorkflowRecord;

const answered = record("w-1", { handedBack });

describe("Mission Control workflow list (REQ-3.1)", () => {
  it("shows an answered Factory build as handed back while its Factory item is still asked", () => {
    const html = renderToStaticMarkup(
      <WorkflowRow record={answered} factoryItem={{ asked: true }} />,
    );
    expect(html).toContain("Handed back to the Factory: Leave it for me");
  });

  it("falls back to Completed when the Factory item is unknown or has moved on", () => {
    for (const item of [undefined, { asked: false }]) {
      const html = renderToStaticMarkup(<WorkflowRow record={answered} factoryItem={item} />);
      expect(html).not.toContain("Handed back");
      expect(html).toContain("1 of 1 stages completed");
    }
    // Before the first read of the items, the list shows the build as completed.
    const read = vi.fn(async () => ({ asked: true }));
    const html = renderToStaticMarkup(
      <MissionControlWorkflows entries={[answered]} loading={false} factoryItem={read} />,
    );
    expect(html).not.toContain("Handed back");
    expect(html).toContain("1 of 1 stages completed");
  });

  it("reads the Factory item only for answered Factory builds still waiting", async () => {
    const plain = record("w-2", {});
    const chat = record("w-3", { handedBack }, { origin: { kind: "chat" } });
    const unreadable = record("w-4", { handedBack });
    const moved = record("w-5", { handedBack });
    const taken = record("w-6", { handedBack });
    const read = vi.fn(async (entry: WorkflowRecord) => {
      if (entry.id === "w-4") throw new Error("Could not read the Factory.");
      if (entry.id === "w-5") return undefined;
      return { asked: entry.id !== "w-6" };
    });
    const entries = [answered, plain, chat, unreadable, moved, taken];
    const first = await readFactoryItems(entries, read);
    expect(read.mock.calls.map(([entry]) => entry.id)).toEqual(["w-1", "w-4", "w-5", "w-6"]);
    expect([...first.items]).toEqual([["w-1", { asked: true }]]);
    expect([...first.settled]).toEqual(["w-5", "w-6"]);

    // Settled builds are not read again; a failed read keeps the item read before.
    read.mockClear();
    read.mockRejectedValue(new Error("Could not read the Factory."));
    const second = await readFactoryItems(entries, read, first);
    expect(read.mock.calls.map(([entry]) => entry.id)).toEqual(["w-1", "w-4"]);
    expect([...second.items]).toEqual([["w-1", { asked: true }]]);
    expect([...second.settled]).toEqual(["w-5", "w-6"]);

    // Builds no longer listed are dropped.
    const third = await readFactoryItems([plain], read, second);
    expect(third.items.size + third.settled.size).toBe(0);
  });

  it("shows Completed for a build whose stop is still pending", () => {
    const pending = record("w-7", { handedBack }, { origin: factory, stopPending: true });
    const html = renderToStaticMarkup(
      <WorkflowRow record={pending} factoryItem={{ asked: true }} />,
    );
    expect(html).not.toContain("Handed back");
  });
});
