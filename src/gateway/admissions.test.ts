import { expect, it, vi } from "vitest";
import type { AgentSession, AgentSpec } from "../agents/index.js";
import { Admissions } from "./admissions.js";

it("holds new sessions and warm prompts while an admitted turn finishes", async () => {
  let held = false;
  const gate = new Admissions(() => (held ? "Draining" : undefined));
  let finish!: () => void;
  const turn = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const prompt = vi.fn(() => turn);
  const start = vi.fn(async () => ({ prompt }) as unknown as AgentSession);
  const agents = gate.guard({ start, restore: start });
  const spec = {} as AgentSpec;
  await agents.start(spec);
  const warm = await agents.restore?.(spec, "prior");
  const result = warm?.prompt("first");
  held = true;
  expect(gate.remaining).toBe(1);
  await expect(agents.start(spec)).rejects.toThrow("maintenance");
  await expect(warm?.prompt("next")).rejects.toThrow("maintenance");
  finish();
  await result;
  expect(gate.remaining).toBe(0);
  held = false;
  await warm?.prompt("retry");
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenCalledTimes(2);
});
