import { useEffect, useState } from "react";

/**
 * How the Factory page looks around its wallpaper: how far the wallpaper fades into the theme's
 * own background, how much the liquid glass blurs what lies behind it, and how solid its tint
 * is. Kept in this browser,
 * like the wallpaper, never sent to the backend, and followed in every window of this origin.
 */

const transparencyKey = "code60.factoryWallpaperTransparency";
const blurKey = "code60.factoryGlassBlur";
const opacityKey = "code60.factoryGlassOpacity";
const changed = "code60.factoryAppearance.changed";

/** Wallpaper transparency, in percent: 0 shows the image as it is, 100 only the background. */
export const wallpaperTransparencyDefault = 0;
export const wallpaperTransparencyMax = 100;
/** Glass blur, in CSS pixels. */
export const glassBlurDefault = 3;
export const glassBlurMax = 20;
/** Glass opacity, in percent: 0 is clear glass, 100 the solid layer color. */
export const glassOpacityDefault = 42;
export const glassOpacityMax = 100;

export interface FactoryAppearance {
  /** How far the wallpaper fades into the theme's background, 0 to 100 percent. */
  transparency: number;
  /** How much the glass blurs what lies behind it, 0 to 20 pixels. */
  blur: number;
  /** How solid the glass's tint is, 0 to 100 percent. */
  opacity: number;
}

/** A saved value as a whole number from 0 to `max`; anything else is the default. */
export function parseAppearanceValue(value: string | null, fallback: number, max: number): number {
  if (value === null || value.trim() === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(0, Math.round(number)));
}

function read(key: string, fallback: number, max: number): number {
  try {
    return parseAppearanceValue(localStorage.getItem(key), fallback, max);
  } catch {
    // Storage this browser refuses leaves the defaults.
    return fallback;
  }
}

/** The saved appearance, or the defaults. */
export function readFactoryAppearance(): FactoryAppearance {
  return {
    transparency: read(transparencyKey, wallpaperTransparencyDefault, wallpaperTransparencyMax),
    blur: read(blurKey, glassBlurDefault, glassBlurMax),
    opacity: read(opacityKey, glassOpacityDefault, glassOpacityMax),
  };
}

function save(key: string, value: number, max: number) {
  const kept = parseAppearanceValue(String(value), 0, max);
  try {
    localStorage.setItem(key, String(kept));
  } catch {
    // Not kept, but this window still shows it until it reloads.
  }
  window.dispatchEvent(new CustomEvent(changed, { detail: { key, value: kept } }));
}

/** Keeps how far the wallpaper fades into the background, 0 to 100 percent. */
export function saveWallpaperTransparency(value: number): void {
  save(transparencyKey, value, wallpaperTransparencyMax);
}

/** Keeps how much the glass blurs, 0 to 20 pixels. */
export function saveGlassBlur(value: number): void {
  save(blurKey, value, glassBlurMax);
}

/** Keeps how solid the glass's tint is, 0 to 100 percent. */
export function saveGlassOpacity(value: number): void {
  save(opacityKey, value, glassOpacityMax);
}

/** The Factory page's appearance, kept current as it changes in any window. */
export function useFactoryAppearance(): FactoryAppearance {
  const [appearance, setAppearance] = useState(readFactoryAppearance);
  useEffect(() => {
    // Without a window (a test, a server render) there is nothing to follow.
    if (typeof window === "undefined") return;
    // A value storage refused still reaches this window through the event itself.
    const local = (event: Event) => {
      const { key, value } = (event as CustomEvent<{ key: string; value: number }>).detail;
      setAppearance((current) =>
        key === transparencyKey
          ? { ...current, transparency: value }
          : key === blurKey
            ? { ...current, blur: value }
            : key === opacityKey
              ? { ...current, opacity: value }
              : current,
      );
    };
    const other = (event: StorageEvent) => {
      if (event.key === null || [transparencyKey, blurKey, opacityKey].includes(event.key))
        setAppearance(readFactoryAppearance());
    };
    window.addEventListener(changed, local);
    window.addEventListener("storage", other);
    return () => {
      window.removeEventListener(changed, local);
      window.removeEventListener("storage", other);
    };
  }, []);
  return appearance;
}
