import { SelectItem } from "@carbon/react";
import { useEffect, useState } from "react";
import type {
  FactoryModelRequest,
  ModelControls,
  ModelSettings,
  PluginProjectRequest,
} from "../../bridge/index.js";
import { Button as AppButton, Select as CarbonSelect, ErrorNotice } from "../kit.js";

export type ReadModels = (request: FactoryModelRequest) => Promise<ModelControls>;
export interface ModelSource {
  identity: PluginProjectRequest;
  modelOptions?: ReadModels | undefined;
}

/** Both the project defaults and a single build use the provider's live controls. */
export function useBuildModels({
  identity: { projectId, databaseEpoch },
  modelOptions,
  provider,
  connected,
  chosen,
  onChange,
  busy = false,
  verifier = false,
}: ModelSource & {
  provider: string;
  connected: boolean;
  chosen: ModelSettings;
  onChange(settings: ModelSettings): void;
  busy?: boolean;
  verifier?: boolean;
}) {
  const model = chosen.find((item) => item.category === "model");
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{
    provider: string;
    model: typeof model;
    retry: number;
    controls?: ModelControls;
  }>();
  useEffect(() => {
    if (!provider || !connected || !modelOptions) {
      setResult(undefined);
      return;
    }
    let active = true;
    modelOptions({
      projectId,
      databaseEpoch,
      provider,
      ...(model ? { modelSettings: [model] } : {}),
    }).then(
      (controls) => {
        if (active) setResult({ provider, model, retry, controls });
      },
      () => {
        if (active) setResult({ provider, model, retry });
      },
    );
    return () => {
      active = false;
    };
  }, [projectId, databaseEpoch, provider, connected, model, retry, modelOptions]);
  const currentResult =
    result?.provider === provider && result.model === model && result.retry === retry
      ? result
      : undefined;
  const loading = !!(provider && connected && modelOptions && !currentResult);
  const failed = !!currentResult && !currentResult.controls;
  const controls = currentResult?.controls ?? [];
  const missing = chosen.some(
    (item) =>
      !controls.some(
        (control) =>
          control.id === item.configId &&
          control.category === item.category &&
          control.options.some(({ value }) => value === item.value),
      ),
  );
  const fields = (
    <>
      {connected && loading && <p role="status">Loading model settings…</p>}
      {connected && failed && (
        <>
          <ErrorNotice
            message={
              model
                ? "Could not confirm the model. Retry or reset the selection."
                : "Could not load model settings. Retry or use the provider defaults."
            }
          />
          <AppButton
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => setRetry((count) => count + 1)}
          >
            Retry
          </AppButton>
        </>
      )}
      {provider && connected && !loading && !failed && controls.length === 0 && (
        <p role="status">This provider offers no model settings.</p>
      )}
      {connected &&
        controls.map((control) => {
          const isModel = control.category === "model";
          const current = control.options.find((option) => option.value === control.currentValue);
          return (
            <CarbonSelect
              key={control.id}
              labelText={verifier ? `Verifier ${control.name}` : control.name}
              disabled={busy || loading}
              value={chosen.find((item) => item.configId === control.id)?.value ?? ""}
              onChange={(event) => {
                const value = event.target.value;
                const next = { configId: control.id, category: control.category, value };
                if (isModel) {
                  onChange(value ? [next] : []);
                } else {
                  const rest = chosen.filter((item) => item.configId !== control.id);
                  onChange(value ? [...rest, next] : rest);
                }
              }}
            >
              <SelectItem
                value=""
                text={
                  current && !isModel ? `Provider default (${current.name})` : "Provider default"
                }
              />
              {control.options.map((option) => (
                <SelectItem
                  key={option.value}
                  value={option.value}
                  text={option.group ? `${option.group} / ${option.name}` : option.name}
                />
              ))}
            </CarbonSelect>
          );
        })}

      {!loading && missing && (
        <>
          <p role="status">Could not confirm {chosen.map((item) => item.value).join(", ")}.</p>
          <AppButton type="button" variant="secondary" disabled={busy} onClick={() => onChange([])}>
            Reset model settings
          </AppButton>
        </>
      )}
    </>
  );
  return { fields, loading, pending: loading || missing };
}
