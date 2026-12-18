import { Slider } from "@carbon/react";
import {
  glassBlurMax,
  saveGlassBlur,
  saveWallpaperTransparency,
  useFactoryAppearance,
  wallpaperTransparencyMax,
} from "./factory-appearance.js";
import { useFactoryWallpaper } from "./factory-wallpaper.js";

/**
 * Settings → Appearance: how far the Factory wallpaper fades into the theme's background, and how
 * much the Factory's glass blurs what lies behind it.
 */
export function FactoryAppearanceSetting() {
  const { transparency, blur } = useFactoryAppearance();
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
    </>
  );
}
