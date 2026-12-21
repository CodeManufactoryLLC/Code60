import type { AgentSession, AgentSpec, Agents } from "../agents/index.js";
import { type ModelControls, type ModelSettings, modelControls } from "../contracts/index.js";
import { bindPermissions, type Clock, closeSession, denyAll, openSession } from "./kernel/index.js";

const OPTIONS_START_MS = 30_000;
type ModelSession = Pick<AgentSession, "sessionState" | "setMode">;

function offered(controls: ModelControls, item: ModelSettings[number]) {
  return controls.find(
    (control) =>
      control.id === item.configId &&
      control.category === item.category &&
      control.options.some((option) => option.value === item.value),
  );
}

/** A connector can also update the model between turns in an existing session. */
export function modelSettingsConfirmed(session: ModelSession, settings: ModelSettings): boolean {
  const controls = modelControls(session.sessionState);
  return settings.every((item) => offered(controls, item)?.currentValue === item.value);
}

/** Re-read after each change. Switching models can replace dependent controls. */
export async function applyModelSettings(
  session: ModelSession,
  settings: ModelSettings,
  signal: AbortSignal,
) {
  const current = (item: ModelSettings[number]) =>
    offered(modelControls(session.sessionState), item);
  const ordered = settings.toSorted(
    (a, b) => Number(b.category === "model") - Number(a.category === "model"),
  );
  for (const item of ordered) {
    signal.throwIfAborted();
    const control = current(item);
    if (!control) throw new Error("Model setting unavailable.");
    if (control.currentValue === item.value) continue;
    if (!session.setMode) throw new Error("The provider cannot change model settings.");
    await session.setMode({ source: "config", configId: item.configId, value: item.value });
    if (current(item)?.currentValue !== item.value) throw new Error("Model setting unconfirmed.");
  }
  if (!modelSettingsConfirmed(session, settings))
    throw new Error("The provider changed a selected setting.");
}

/** Ask a verified connector for its current choices. No turn, tools or granted permissions. */
export async function inspectModelOptions(
  { agents, clock }: { agents: Agents; clock: Clock },
  spec: AgentSpec,
  signal: AbortSignal,
  settings?: ModelSettings,
) {
  try {
    const session = await openSession(
      agents,
      { ...spec, mcpServers: [] },
      { clock, signal, startTimeoutMs: OPTIONS_START_MS },
    );
    try {
      bindPermissions(session, denyAll);
      if (settings) await applyModelSettings(session, settings, signal);
      return modelControls(session.sessionState);
    } finally {
      await closeSession(session);
    }
  } catch {
    throw new Error("Could not confirm model settings. Check the provider and try again.");
  }
}
