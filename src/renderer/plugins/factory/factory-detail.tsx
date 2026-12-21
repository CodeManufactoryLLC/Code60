import { useEffect, useState } from "react";
import type { FactorySettings } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice } from "../../kit.js";
import type { ModelSource } from "../build-models.js";
import type { LineGates } from "./factory-line-gates.js";
import { type FactoryNextPull, factoryNextPull, nextPullText } from "./factory-model.js";
import {
  FACTORY_SETTINGS_FORM_ID,
  type FactoryRead,
  FactorySettingsForm,
} from "./factory-settings.js";

/**
 * When the Factory next pulls from its queue, counting down each second while it waits for
 * Building's gate on the line and then for its next check. `now` is for tests; the page reads the
 * clock.
 */
export function FactoryNextPullTimer({ next, now }: { next: FactoryNextPull; now?: number }) {
  const [clock, setClock] = useState(() => Date.now());
  const counting = next.kind === "waiting" && now === undefined;
  useEffect(() => {
    if (!counting) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);
  const text = nextPullText(next, now ?? clock);
  if (!text) return null;
  return (
    // A timer role is not read out on every second; the text is there when someone looks.
    <p className="factory-next-pull" role="timer" aria-live="off">
      {text}
    </p>
  );
}

/**
 * One project's Factory, as its project's Settings tab shows it: when it next pulls, then its
 * switch and settings with Save. Its specs are on the Factory line, not repeated here.
 */
export function FactoryDetail({
  models,
  open,
  factory,
  busy,
  error,
  onSave,
  gates,
  building = 0,
}: {
  models?: ModelSource | undefined;
  /** The line's gates: Building's decides when the next pull comes. */
  gates?: LineGates | undefined;
  /** How many specs Building holds on the line, for its backpressure limit. */
  building?: number;
  /** Whether the project is open: the Factory only works on an open project. */
  open: boolean;
  factory: FactoryRead;
  busy: boolean;
  /** Why the last save failed, if it did. */
  error: string | undefined;
  onSave(settings: FactorySettings, enabled: boolean): void;
}) {
  return (
    <div className="factory-detail">
      {factory.state === "loading" && <p className="empty">Reading the Factory…</p>}
      {factory.state === "failed" && <ErrorNotice message={factory.error} />}
      {factory.state === "ready" && (
        <>
          <FactoryNextPullTimer next={factoryNextPull(factory.factory, open, gates, building)} />
          {error && <ErrorNotice message={error} />}
          <FactorySettingsForm
            models={models}
            key={factory.factory.revision}
            factory={factory.factory}
            onSave={onSave}
          />
          <div className="factory-settings-actions">
            <AppButton
              variant="primary"
              type="submit"
              form={FACTORY_SETTINGS_FORM_ID}
              disabled={busy}
            >
              Save
            </AppButton>
          </div>
        </>
      )}
    </div>
  );
}
