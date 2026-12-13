import { Accordion, AccordionItem, Tab, TabList, TabPanel, TabPanels, Tabs } from "@carbon/react";
import { useEffect, useState } from "react";
import type { FactorySettings, ProjectTask } from "../../../bridge/index.js";
import { Button as AppButton, ErrorNotice, Icon, PageTitle } from "../../kit.js";
import {
  type FactoryCard,
  type FactoryNextPull,
  type FactoryStage,
  factoryNextPull,
  factoryStages,
  nextPullText,
} from "./factory-model.js";
import {
  FACTORY_SETTINGS_FORM_ID,
  type FactoryRead,
  FactorySettingsForm,
} from "./factory-settings.js";

/** The detail page's tabs, in the order it shows them. */
const FACTORY_DETAIL_TABS = ["specs", "settings"] as const;
export type FactoryDetailTab = (typeof FACTORY_DETAIL_TABS)[number];

export type FactoryTasksRead =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; tasks: readonly ProjectTask[] };

/**
 * When the Factory next pulls from its queue, counting down each second while it waits for its
 * minutes between builds. `now` is for tests; the page reads the clock.
 */
export function FactoryNextPullTimer({ next, now }: { next: FactoryNextPull; now?: number }) {
  const [clock, setClock] = useState(() => Date.now());
  const counting = next.kind === "at" && now === undefined;
  useEffect(() => {
    if (!counting) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);
  return (
    // A timer role is not read out on every second; the text is there when someone looks.
    <p className="factory-next-pull" role="timer" aria-live="off">
      {nextPullText(next, now ?? clock)}
    </p>
  );
}

/**
 * One stage as an accordion row: its number in the pipeline, name and count, open while it holds a
 * spec.
 */
export function FactoryStageItem({
  stage,
  number,
  onOpenSpec,
}: {
  stage: FactoryStage;
  /** The stage's place in the pipeline, from 1. */
  number: number;
  onOpenSpec?: ((specId: string) => void) | undefined;
}) {
  return (
    <AccordionItem
      title={`${number}. ${stage.name} (${stage.specs.length})`}
      open={stage.specs.length > 0}
    >
      {stage.specs.length === 0 ? (
        <p className="empty">No specs in this stage.</p>
      ) : (
        <ul className="factory-stage-specs" aria-label={`Specs in ${stage.name}`}>
          {stage.specs.map((spec) => (
            <li key={spec.taskId}>
              {onOpenSpec ? (
                <AppButton onClick={() => onOpenSpec(spec.specId)}>{spec.name}</AppButton>
              ) : (
                <span className="factory-stage-spec-name">{spec.name}</span>
              )}
              {spec.pull !== undefined && (
                <span className="factory-stage-spec-meta"> · Pull request #{spec.pull}</span>
              )}
              {spec.note && <p className="factory-stage-spec-note">{spec.note}</p>}
            </li>
          ))}
        </ul>
      )}
    </AccordionItem>
  );
}

/**
 * One project's Factory (KB-ARCH-019), titled with its name: the Specs tab lists each stage and
 * the specs in it; the Settings tab holds its switch and settings.
 */
export function FactoryDetail({
  card,
  open,
  factory,
  tasks,
  tab,
  busy,
  error,
  onTab,
  onBack,
  onSave,
  onOpenSpec,
}: {
  card: FactoryCard;
  /** Whether the project is open: the Factory only works on an open project. */
  open: boolean;
  factory: FactoryRead;
  tasks: FactoryTasksRead;
  tab: FactoryDetailTab;
  busy: boolean;
  /** Why the last save failed, if it did. */
  error: string | undefined;
  onTab(tab: FactoryDetailTab): void;
  onBack(): void;
  onSave(settings: FactorySettings, enabled: boolean): void;
  /** Opens a spec on the Specs page; absent while the Specs plugin is off. */
  onOpenSpec?: ((specId: string) => void) | undefined;
}) {
  const stages =
    factory.state === "ready" && tasks.state === "ready"
      ? factoryStages(tasks.tasks, factory.factory)
      : undefined;
  return (
    <main
      className="specs-page specs-page--scroll factory-page factory-detail"
      aria-label={`${card.name} Factory`}
    >
      <div className="specs-main">
        <PageTitle page="factory">{card.name}</PageTitle>
        <div className="factory-toolbar">
          <AppButton variant="quiet" onClick={onBack}>
            <Icon name="arrow--left" />
            Factories
          </AppButton>
        </div>
        {factory.state === "ready" && tasks.state === "ready" && (
          <FactoryNextPullTimer next={factoryNextPull(factory.factory, tasks.tasks, open)} />
        )}
        <Tabs
          selectedIndex={FACTORY_DETAIL_TABS.indexOf(tab)}
          onChange={({ selectedIndex }) => onTab(FACTORY_DETAIL_TABS[selectedIndex] ?? "specs")}
        >
          <TabList aria-label={`${card.name} Factory`}>
            <Tab>Specs</Tab>
            <Tab>Settings</Tab>
          </TabList>
          <TabPanels>
            <TabPanel>
              {factory.state === "failed" && <ErrorNotice message={factory.error} />}
              {tasks.state === "failed" && <ErrorNotice message={tasks.error} />}
              {(factory.state === "loading" || tasks.state === "loading") && (
                <p className="empty">Reading the Factory…</p>
              )}
              {stages && (
                <Accordion className="factory-stages">
                  {stages.map((stage, index) => (
                    <FactoryStageItem
                      key={stage.id}
                      stage={stage}
                      number={index + 1}
                      onOpenSpec={onOpenSpec}
                    />
                  ))}
                </Accordion>
              )}
            </TabPanel>
            <TabPanel>
              {error && <ErrorNotice message={error} />}
              {factory.state === "loading" && <p className="empty">Reading the Factory…</p>}
              {factory.state === "failed" && <ErrorNotice message={factory.error} />}
              {factory.state === "ready" && (
                <>
                  <FactorySettingsForm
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
            </TabPanel>
          </TabPanels>
        </Tabs>
      </div>
    </main>
  );
}
