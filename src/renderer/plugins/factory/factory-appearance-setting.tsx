import { Slider } from "@carbon/react";
import {
  glassBlurMax,
  glassOpacityMax,
  saveGlassBlur,
  saveGlassOpacity,
  saveWallpaperTransparency,
  useFactoryAppearance,
  wallpaperTransparencyMax,
} from "./factory-appearance.js";
import { useFactoryWallpaper } from "./factory-wallpaper.js";

/**
 * Settings → Appearance: how far the Factory wallpaper fades into the theme's background, how
 * much the Factory's glass blurs what lies behind it, and how solid the glass is.
 */
export function FactoryAppearanceSetting() {
  const { transparency, blur, opacity } = useFactoryAppearance();
  const wallpaper = useFactoryWallpaper();
  return (
    <>
      <div className="settings-row factory-appearance-setting">
        <Slider
          labelText="Background transparency"
          min={0}
          max={wallpaperTransparencyMax}
          step={1}
          value={transparency}
          formatLabel={(value) => `${value}%`}
          ariaLabelInput="Background transparency, percent"
          disabled={!wallpaper}
          onChange={({ value }) => saveWallpaperTransparency(value)}
        />
        <p className="factory-appearance-note">
          {wallpaper
            ? "Fades the wallpaper into the theme's background."
            : "Choose a wallpaper to fade it into the theme's background."}
        </p>
      </div>
      <div className="settings-row factory-appearance-setting">
        <Slider
          labelText="Glass blur"
          min={0}
          max={glassBlurMax}
          step={1}
          value={blur}
          formatLabel={(value) => `${value} px`}
          ariaLabelInput="Glass blur, pixels"
          onChange={({ value }) => saveGlassBlur(value)}
        />
        <p className="factory-appearance-note">
          How much the Factory's stage headers and spec cards blur what lies behind them.
        </p>
      </div>
      <div className="settings-row factory-appearance-setting">
        <Slider
          labelText="Glass opacity"
          min={0}
          max={glassOpacityMax}
          step={1}
          value={opacity}
          formatLabel={(value) => `${value}%`}
          ariaLabelInput="Glass opacity, percent"
          onChange={({ value }) => saveGlassOpacity(value)}
        />
        <p className="factory-appearance-note">
          How solid the Factory's stage headers and spec cards are: 0% is clear glass, 100% hides
          what lies behind them.
        </p>
      </div>
    </>
  );
}
