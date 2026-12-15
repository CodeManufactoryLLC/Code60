import { useId } from "react";
import type { ApplicationClient, UpdateAction, UpdateState } from "../bridge/index.js";
import { SettingsCard, SettingsHeader } from "./settings-layout.js";

const terminal: UpdateState = {
  revision: 0,
  status: "unavailable",
  version: null,
  percent: 0,
  autoCheck: false,
  message: "Code60 does not update itself. Pull a newer image and recreate the container.",
};
export function useUpdates(_api: ApplicationClient, version?: string) {
  return {
    state: { ...terminal, version: version ?? null },
    error: "",
    savingPreference: false,
    act: async (_action: UpdateAction): Promise<void> => {
      throw new Error("Code60 does not update itself.");
    },
  };
}
export function useUpdateNotice(_state: UpdateState | undefined, _enabled: boolean) {
  return { notice: null, dismiss() {} };
}
export function UpdateIndicator(_props: { state: UpdateState | undefined; onOpen(): void }) {
  return null;
}

export function UpdatesSection({ updates }: { updates: ReturnType<typeof useUpdates> }) {
  const id = useId();
  return (
    <section id="app-updates" className="settings-section" aria-labelledby={id}>
      <SettingsHeader page="updates" id={id} />
      <SettingsCard title="Version">
        <p>{updates.state.version ?? "Unavailable"}</p>
      </SettingsCard>
    </section>
  );
}
