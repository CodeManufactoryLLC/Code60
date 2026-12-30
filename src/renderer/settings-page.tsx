import { type ReactNode, useId } from "react";
import type { Versions } from "../bridge/index.js";
import { AboutSection } from "./about-section.js";
import {
  type ColorScheme,
  type Palette,
  type PaletteChoices,
  palettes,
  parseTheme,
  type Theme,
} from "./appearance.js";
import { AutoApproveSettings } from "./auto-approve-settings.js";
import { Button } from "./carbon/button.js";
import { RadioButton as CarbonRadioButton } from "./carbon/choices.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { KeyboardShortcutsSettings } from "./keyboard-shortcuts-settings.js";
import { type SettingsSectionId, settingsLabels } from "./navigation.js";
import { ControlDescription } from "./overlays.js";
import { type RulesApi, RulesSettings } from "./rules-settings.js";
import { SettingsCard, SettingsHeader } from "./settings-layout.js";
import { type RowDensity, rowDensities, type TableLines } from "./table-preferences.js";
import { TextSettings } from "./text-settings.js";
import type { TextStyles } from "./typography.js";
export function SettingsPage({
  section,
  archive,
  updates,
  versions,
  memory,
  notifications,
  pollingControls,
  autoApproval = true,
  onAutoApprovalChange,
  githubAutoApproval = false,
  onGithubAutoApprovalChange,
  rulesApi,
  theme,
  onTheme,
  paletteChoices,
  onPalette,
  hasCustomAccent,
  accentColor,
  onAccentColor,
  textStyles,
  onTextStyles,
  lines,
  onLines,
  density,
  onDensity,
  fit,
  onFit,
  signals,
  onSignals,
  charts,
  onCharts,
}: {
  section: SettingsSectionId | null;
  /** Settings, Archive; absent where the page is not built, such as in previews. */
  archive?: ReactNode;
  updates: ReactNode;
  versions: Versions | undefined;
  memory?: ReactNode;
  notifications?: ReactNode;
  pollingControls: ReactNode;
  autoApproval?: boolean;
  onAutoApprovalChange?: ((enabled: boolean) => Promise<void>) | undefined;
  githubAutoApproval?: boolean;
  onGithubAutoApprovalChange?: ((enabled: boolean) => Promise<void>) | undefined;
  /** Absent until the backend snapshot arrives; Settings → Rules stays disabled until then. */
  rulesApi?: RulesApi | undefined;
  signals: boolean;
  onSignals(on: boolean): void;
  charts: boolean;
  onCharts(on: boolean): void;
  paletteChoices: PaletteChoices;
  onPalette(mode: ColorScheme, palette: Palette): void;
  hasCustomAccent: boolean;
  accentColor: string;
  onAccentColor(color: string | null): void;
  theme: Theme;
  onTheme(theme: Theme): void;
  textStyles: TextStyles;
  onTextStyles(styles: TextStyles): void;
  lines: TableLines;
  onLines(lines: TableLines): void;
  density: RowDensity;
  onDensity(density: RowDensity): void;
  fit: boolean;
  onFit(fit: boolean): void;
}) {
  const id = useId();
  const settingsPanel = (page: SettingsSectionId, children: ReactNode) => (
    <div
      role="tabpanel"
      id={`panel-settings-${page}`}
      aria-label={settingsLabels[page]}
      hidden={section !== page}
    >
      {children}
    </div>
  );
  return (
    <main
      className="settings-page"
      aria-label={section ? settingsLabels[section] : undefined}
      hidden={section === null}
    >
      {settingsPanel("memory", memory)}
      {settingsPanel("archive", archive)}
      {settingsPanel(
        "appearance",
        <section className="settings-section" aria-labelledby={`${id}-appearance`}>
          <SettingsHeader page="appearance" id={`${id}-appearance`} />
          <SettingsCard title="Color theme">
            <div className="settings-row">
              <CarbonSelect
                className="field-choice"
                labelText={<>Theme</>}
                aria-label="Theme"
                value={theme}
                onChange={(event) => onTheme(parseTheme(event.target.value))}
              >
                <option value="light">Light</option>
                <option value="dark">Dark</option>
                <option value="system">System</option>
              </CarbonSelect>
            </div>
            {(["light", "dark"] as const).map((mode) => (
              <div className="settings-row palette-row" key={mode}>
                <span id={`${id}-${mode}`}>{mode === "light" ? "Light mode" : "Dark mode"}</span>
                <div
                  className="palette-options"
                  role="radiogroup"
                  aria-labelledby={`${id}-${mode}`}
                >
                  {palettes[mode].map((palette) => (
                    <CarbonRadioButton
                      key={palette.id}
                      name={`${id}-${mode}`}
                      value={palette.id}
                      checked={paletteChoices[mode].id === palette.id}
                      onChange={() => onPalette(mode, palette)}
                      labelText={
                        <>
                          <span
                            aria-hidden="true"
                            className="palette-preview"
                            style={{ color: palette.accent }}
                            data-color-scheme={mode}
                            data-palette={palette.id}
                          />
                          {palette.label}
                        </>
                      }
                    />
                  ))}
                </div>
              </div>
            ))}
            <div className="settings-row accent-color-setting">
              <label htmlFor={`${id}-accent`}>Accent color</label>
              <div className="accent-color-controls">
                <input
                  type="color"
                  id={`${id}-accent`}
                  value={accentColor}
                  onChange={(event) => onAccentColor(event.currentTarget.value)}
                />
                <span>{accentColor.toUpperCase()}</span>
                <Button
                  variant="quiet"
                  className="small"
                  disabled={!hasCustomAccent}
                  onClick={() => onAccentColor(null)}
                >
                  Reset
                </Button>
              </div>
            </div>
          </SettingsCard>
          <SettingsCard title="Accessibility">
            <div className="settings-row">
              <CarbonSwitch
                labelText={
                  <>
                    <span className="settings-label">
                      <span id={`${id}-signals-label`}>Signal colors</span>
                      <ControlDescription id={`${id}-signals`}>
                        Adds color to status labels, banners, and toasts. Every state keeps its icon
                        and written label, so nothing depends on color alone.
                      </ControlDescription>
                    </span>
                  </>
                }
                checked={signals}
                aria-labelledby={`${id}-signals-label`}
                aria-describedby={`${id}-signals`}
                onChange={(checked) => onSignals(checked)}
              />
            </div>
          </SettingsCard>
        </section>,
      )}
      {settingsPanel(
        "table-defaults",
        <section className="settings-section" aria-labelledby={`${id}-table`}>
          <SettingsHeader
            page="table-defaults"
            id={`${id}-table`}
            tip="Defaults for tables without local overrides. Use each table’s Settings to customize it."
          />
          <SettingsCard title="Lines">
            {(
              [
                ["horizontal", "Row lines"],
                ["vertical", "Column lines"],
                ["heading", "Heading lines"],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="settings-row">
                <CarbonSwitch
                  labelText={<>{label}</>}
                  checked={lines[key]}
                  onChange={(checked) => onLines({ ...lines, [key]: checked })}
                />
              </div>
            ))}
          </SettingsCard>
          <SettingsCard title="Layout">
            <div className="settings-row">
              <span id={`${id}-density`}>Row density</span>
              <div
                className="segmented table-density-selector"
                role="radiogroup"
                aria-labelledby={`${id}-density`}
              >
                {rowDensities.map((entry) => (
                  <div key={entry.id} className="segmented-option">
                    <CarbonRadioButton
                      labelText={<>{entry.label}</>}
                      name="row-density"
                      value={entry.id}
                      checked={density === entry.id}
                      onChange={() => onDensity(entry.id)}
                    />
                  </div>
                ))}
              </div>
            </div>
            <div className="settings-row">
              <CarbonSwitch
                labelText={<>Fit columns to width</>}
                checked={fit}
                onChange={(checked) => onFit(checked)}
              />
            </div>
            <div className="settings-row">
              <CarbonSwitch
                labelText={
                  <>
                    <span className="settings-label">
                      <span id={`${id}-charts-label`}>Inline charts</span>
                      <ControlDescription id={`${id}-charts`}>
                        Shows turn time, event activity, and the last two minutes of state for each
                        session.
                      </ControlDescription>
                    </span>
                  </>
                }
                checked={charts}
                aria-labelledby={`${id}-charts-label`}
                aria-describedby={`${id}-charts`}
                onChange={(checked) => onCharts(checked)}
              />
            </div>
          </SettingsCard>
        </section>,
      )}
      {settingsPanel(
        "auto-approve",
        <AutoApproveSettings
          enabled={autoApproval}
          onChange={onAutoApprovalChange}
          github={githubAutoApproval}
          onGithubChange={onGithubAutoApprovalChange}
        />,
      )}
      {settingsPanel("notifications", notifications)}
      {settingsPanel("keyboard-shortcuts", <KeyboardShortcutsSettings />)}
      {settingsPanel("rules", <RulesSettings api={rulesApi} active={section === "rules"} />)}
      {settingsPanel("text", <TextSettings textStyles={textStyles} onTextStyles={onTextStyles} />)}
      {settingsPanel("polling-settings", pollingControls)}
      {settingsPanel("updates", updates)}
      {settingsPanel("about", <AboutSection versions={versions} />)}
    </main>
  );
}
