import { useId } from "react";
import type { TokenVisionColors } from "./appearance.js";
import { Button } from "./carbon/button.js";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { pageDefinitions } from "./navigation.js";
import { PageTitle } from "./page-title.js";
import { SettingsCard } from "./settings-layout.js";

const modes = [
  { mode: "light", label: "Light mode text color" },
  { mode: "dark", label: "Dark mode text color" },
] as const;

/** Experiments page for TokenVision: AI-generated text in Oxanium, with a color for each color scheme. */
export function TokenVisionPage({
  enabled,
  colors,
  themeColors,
  onEnabledChange,
  onColorChange,
}: {
  enabled: boolean;
  colors: TokenVisionColors;
  /** Shown in a swatch until the user picks a color for that mode. */
  themeColors: Record<"light" | "dark", string>;
  onEnabledChange(enabled: boolean): void;
  onColorChange(mode: "light" | "dark", color: string | null): void;
}) {
  const id = useId();
  return (
    <main className="token-vision-page" aria-label={pageDefinitions["token-vision"].label}>
      <PageTitle page="token-vision" />
      <SettingsCard title="TokenVision">
        <div className="settings-row">
          <CarbonSwitch
            labelText={<>Show AI-generated text in Oxanium</>}
            checked={enabled}
            onChange={onEnabledChange}
          />
        </div>
        {modes.map(({ mode, label }) => {
          const color = colors[mode];
          return (
            <div className="settings-row accent-color-setting" key={mode}>
              <label htmlFor={`${id}-${mode}`}>{label}</label>
              <div className="accent-color-controls">
                <input
                  type="color"
                  id={`${id}-${mode}`}
                  value={color ?? themeColors[mode]}
                  disabled={!enabled}
                  onChange={(event) => onColorChange(mode, event.currentTarget.value)}
                />
                <span>{color ? color.toUpperCase() : "Theme color shade"}</span>
                <Button
                  variant="quiet"
                  className="small"
                  disabled={!enabled || !color}
                  onClick={() => onColorChange(mode, null)}
                >
                  Reset
                </Button>
              </div>
            </div>
          );
        })}
      </SettingsCard>
    </main>
  );
}
