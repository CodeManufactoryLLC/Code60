import { type DragEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  CODE_MODE_SUPPORT,
  type ModelDefaultAction,
  type Snapshot,
} from "../bridge/index.js";
import { AgentLogo } from "./agent-logo.js";
import { Button } from "./carbon/button.js";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import { OpenRouterKeyRow } from "./openrouter-key.js";
import { ControlDescription } from "./overlays.js";
import { PageTitle } from "./page-title.js";
import {
  type ProviderManagement,
  providerActionReasons,
  providerMoveReason,
} from "./provider-management.js";
import { ProviderMenu } from "./provider-menu.js";
import { moveAnnouncement, orderKeyTarget, PROVIDER_DRAG_TYPE } from "./provider-order.js";

/** Which control of which row keeps focus once a move has re-rendered the list. */
type FocusAfterMove = { position: number; provider: string; control: "handle" | "up" | "down" };

export function ProvidersPage({
  api,
  snapshot,
  management,
  active = true,
}: {
  api: ApplicationClient;
  snapshot: Snapshot | undefined;
  management: ProviderManagement;
  active?: boolean;
}) {
  const setup = snapshot?.agentSetup;
  const list = useRef<HTMLOListElement>(null);
  const focusAfterMove = useRef<FocusAfterMove | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [dragging, setDragging] = useState<string | null>(null);
  // The saved order can arrive before the request finishes. A disabled button cannot take
  // focus, so wait for both the requested position and the controls to be available.
  useEffect(() => {
    const target = focusAfterMove.current;
    if (!target || management.pending) return;
    if (!management.error && setup?.enabled[target.position] !== target.provider) return;
    focusAfterMove.current = null;
    const row = list.current?.querySelector(`[data-provider="${CSS.escape(target.provider)}"]`);
    const control = row?.querySelector<HTMLButtonElement>(`[data-order="${target.control}"]`);
    // A move button that reached an end is disabled, so focus stays on the row's handle.
    (control && !control.disabled
      ? control
      : row?.querySelector<HTMLElement>('[data-order="handle"]')
    )?.focus();
  }, [setup?.enabled, management.pending, management.error]);
  const move = (provider: string, name: string, to: number, control: FocusAfterMove["control"]) => {
    const count = setup?.enabled.length ?? 0;
    if (!setup || to < 0 || to >= count || setup.enabled[to] === provider) return;
    if (providerMoveReason(setup, provider, to, management.pending)) return;
    focusAfterMove.current = { provider, position: to, control };
    setAnnouncement(moveAnnouncement(name, to, count));
    void management.act({ type: "move", provider, index: to });
  };
  return (
    <main className="home-page providers-page" aria-label="Providers">
      <div className="table-controls">
        <PageTitle
          page="providers"
          className="table-title"
          primaryAction={{
            id: "providers-add",
            label: "Add Provider",
            disabled: Boolean(management.addReason),
            reason: management.addReason ?? undefined,
            run: management.add,
          }}
        />
      </div>
      <div className="home-content">
        {management.error && <ErrorNotice message={management.error} />}
        {setup?.enabled.length === 0 && <p>No providers.</p>}
        {Boolean(setup?.enabled.length) && (
          <p id="provider-order-hint" className="provider-order-hint">
            Code60 uses providers in this order, and position 1 is the primary. Drag a row or press
            Alt+Up Arrow or Alt+Down Arrow on it to reorder.
          </p>
        )}
        <ol
          ref={list}
          className="navigation-list provider-order"
          aria-label="Connected providers"
          aria-describedby="provider-order-hint"
        >
          {setup?.enabled.map((id, index) => {
            const provider = setup.providers.find((item) => item.id === id);
            if (!provider) return null;
            const providerId = id as ModelDefaultAction["provider"];
            const defaults = snapshot?.modelDefaults?.providers[providerId];
            const count = setup.enabled.length;
            const moveUpReason =
              index === 0 ? null : providerMoveReason(setup, id, index - 1, management.pending);
            const moveDownReason =
              index === count - 1
                ? null
                : providerMoveReason(setup, id, index + 1, management.pending);
            const handleBlocked = Boolean(
              index === 0 || count <= 2
                ? providerMoveReason(setup, id, index === 0 ? 1 : 0, management.pending)
                : providerActionReasons(setup, id, management.pending).move,
            );
            const onKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
              const to = orderKeyTarget(event.key, event.altKey, index, count);
              if (to === undefined) return;
              event.preventDefault();
              event.stopPropagation();
              const control = (event.target as HTMLElement).getAttribute?.("data-order");
              move(
                id,
                provider.name,
                to,
                control === "up" || control === "down" ? control : "handle",
              );
            };
            const onDrop = (event: DragEvent<HTMLLIElement>) => {
              const dragged = event.dataTransfer.getData(PROVIDER_DRAG_TYPE);
              if (!dragged) return;
              event.preventDefault();
              setDragging(null);
              const name = setup.providers.find((item) => item.id === dragged)?.name ?? dragged;
              move(dragged, name, index, "handle");
            };
            return (
              <li
                key={id}
                className="provider-row"
                data-provider={id}
                data-dragging={dragging === id ? "true" : undefined}
                onKeyDown={onKeyDown}
                onDragOver={(event) => {
                  if (
                    event.dataTransfer.types.includes(PROVIDER_DRAG_TYPE) &&
                    (index > 0 || !setup.management?.primaryBlockedReason)
                  )
                    event.preventDefault();
                }}
                onDrop={onDrop}
              >
                <div className="provider-row-header">
                  <span className="provider-position" aria-hidden="true">
                    {index + 1}.
                  </span>
                  <Button
                    className="icon-button provider-drag-handle"
                    data-order="handle"
                    aria-label={`Reorder ${provider.name}, position ${index + 1} of ${count}`}
                    aria-describedby="provider-order-hint"
                    data-tooltip="Drag to reorder"
                    disabled={handleBlocked}
                    draggable={!handleBlocked}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(PROVIDER_DRAG_TYPE, id);
                      event.dataTransfer.effectAllowed = "move";
                      const row = event.currentTarget.closest("li");
                      if (row) event.dataTransfer.setDragImage(row, 16, 16);
                      // Chrome cancels a drag whose dragstart changes the DOM, so mark it next frame.
                      requestAnimationFrame(() => setDragging(id));
                    }}
                    onDragEnd={() => setDragging(null)}
                  >
                    <Icon name="draggable" />
                  </Button>
                  <AgentLogo id={provider.logo} />
                  <h2>
                    {provider.name}
                    {id === setup.primary && " (Primary)"}
                  </h2>
                  <Button
                    className="icon-button"
                    data-order="up"
                    aria-label={`Move ${provider.name} up`}
                    data-tooltip={moveUpReason ?? "Move up"}
                    disabled={index === 0 || Boolean(moveUpReason)}
                    onClick={() => move(id, provider.name, index - 1, "up")}
                  >
                    <Icon name="arrow--up" />
                  </Button>
                  <Button
                    className="icon-button"
                    data-order="down"
                    aria-label={`Move ${provider.name} down`}
                    data-tooltip={moveDownReason ?? "Move down"}
                    disabled={index === count - 1 || Boolean(moveDownReason)}
                    onClick={() => move(id, provider.name, index + 1, "down")}
                  >
                    <Icon name="arrow--down" />
                  </Button>
                  <ProviderMenu
                    provider={id}
                    name={provider.name}
                    setup={setup}
                    management={management}
                    active={active}
                  />
                </div>
                {id === "code60" && <OpenRouterKeyRow api={api} />}
                {CODE_MODE_SUPPORT[id] === "on" && (
                  <div className="settings-row">
                    <CarbonSwitch
                      labelText={
                        <span className="settings-label">
                          <span id={`code-mode-${id}-label`}>Code Mode</span>
                          <ControlDescription id={`code-mode-${id}-description`}>
                            Agents reach connector tools by writing a short script, so only the
                            result returns to the model. Approving a script approves every tool call
                            in it. Applies to chats and workers that start after a change.
                          </ControlDescription>
                        </span>
                      }
                      checked={!snapshot?.codeModeOff?.[providerId]}
                      disabled={management.pending || !api.setCodeModeOff}
                      aria-labelledby={`code-mode-${id}-label`}
                      aria-describedby={`code-mode-${id}-description`}
                      onChange={(checked) =>
                        void management.setCodeMode({ provider: providerId, off: !checked })
                      }
                    />
                  </div>
                )}
                {(["orchestrator", "worker"] as const).map((role) => {
                  const values = defaults?.[role];
                  if (!values?.length) return null;
                  return (
                    <div className="settings-row" key={role}>
                      <span>
                        {role === "orchestrator" ? "Orchestrator" : "Worker"} model default
                        <small>{values.map((value) => value.name).join(", ")}</small>
                      </span>
                      <Button
                        disabled={management.pending || !api.modelDefault}
                        aria-label={`Clear ${id} ${role} model default`}
                        onClick={() =>
                          void management.clearDefault({
                            type: "clear",
                            provider: providerId,
                            role,
                          })
                        }
                      >
                        Clear
                      </Button>
                    </div>
                  );
                })}
              </li>
            );
          })}
        </ol>
        <span className="sr-only" role="status">
          {announcement}
        </span>
      </div>
    </main>
  );
}
