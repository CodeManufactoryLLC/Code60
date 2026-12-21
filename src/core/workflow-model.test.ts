import { expect, it, vi } from "vitest";
import { emptySessionState, type ModelSettings } from "../contracts/index.js";
import { applyModelSettings, modelSettingsConfirmed } from "./workflow-model.js";

function fixture() {
  const options = (...values: string[]) => values.map((value) => ({ name: value, value }));
  const model = {
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "one",
    options: options("one", "two"),
  };
  const context = {
    id: "context",
    name: "Context",
    category: "model_config",
    currentValue: "small",
    options: options("small", "large"),
  };
  const controls = [model, context];
  const settings = { controls, confirmed: true, reportedAt: "2026-12-01T00:00:00.000Z" };
  const session = { sessionState: { ...emptySessionState(), settings } };
  const pins: ModelSettings = [
    { configId: "model", category: "model", value: "one" },
    { configId: "context", category: "model_config", value: "large" },
  ];
  return { session, model, context, settings, pins, signal: new AbortController().signal };
}

it("checks the entire selection again when a dependent setting changes the model", async () => {
  const { session, model, context, pins, signal } = fixture();
  const setMode = vi.fn(async () => {
    context.currentValue = "large";
    model.currentValue = "two";
  });
  await expect(applyModelSettings({ ...session, setMode }, pins, signal)).rejects.toThrow(
    "changed a selected setting",
  );
  expect(setMode).toHaveBeenCalledExactlyOnceWith({
    source: "config",
    configId: "context",
    value: "large",
  });
});

it("requires a confirmed response and detects a lost selection between turns", async () => {
  const { session, settings, context, pins, signal } = fixture();
  await expect(applyModelSettings(session, pins, signal)).rejects.toThrow("cannot change");
  await expect(
    applyModelSettings({ ...session, setMode: async () => {} }, pins, signal),
  ).rejects.toThrow("unconfirmed");
  context.currentValue = "large";
  expect(modelSettingsConfirmed(session, pins)).toBe(true);
  settings.confirmed = false;
  expect(modelSettingsConfirmed(session, pins)).toBe(false);
  settings.confirmed = true;
  context.options.pop();
  expect(modelSettingsConfirmed(session, pins)).toBe(false);
});
