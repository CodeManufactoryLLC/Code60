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
import { OpenRouterKeyRow } from "./openrouter-key.js";
import { ControlDescription } from "./overlays.js";
import { PageTitle } from "./page-title.js";
import type { ProviderManagement } from "./provider-management.js";
import { ProviderMenu } from "./provider-menu.js";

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
        {setup?.enabled.length === 0 && (
          <p>No providers are connected. Choose Add Provider to connect one.</p>
        )}
        <ul className="navigation-list" aria-label="Connected providers">
          {setup?.enabled.map((id) => {
            const provider = setup.providers.find((item) => item.id === id);
            if (!provider) return null;
            const providerId = id as ModelDefaultAction["provider"];
            const defaults = snapshot?.modelDefaults?.providers[providerId];
            return (
              <li key={id} className="provider-row">
                <div className="provider-row-header">
                  <AgentLogo id={provider.logo} />
                  <h2>
                    {provider.name}
                    {id === setup.primary && " (Primary)"}
                  </h2>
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
        </ul>
      </div>
    </main>
  );
}
