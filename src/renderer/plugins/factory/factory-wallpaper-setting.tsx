import { useId, useRef, useState } from "react";
import { Button as AppButton, errorMessage } from "../../kit.js";
import {
  removeWallpaper,
  saveWallpaper,
  useFactoryWallpaper,
  wallpaperProblem,
} from "./factory-wallpaper.js";

/** Settings → Appearance: choose or remove the image behind the Factory page. */
export function FactoryWallpaperSetting() {
  const id = useId();
  const wallpaper = useFactoryWallpaper();
  const fileInput = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    action().then(
      () => setBusy(false),
      (cause: unknown) => {
        setBusy(false);
        setProblem(errorMessage(cause, "Could not save the wallpaper."));
      },
    );
  };
  const choose = (file: File | undefined) => {
    if (!file) return;
    const refused = wallpaperProblem(file);
    if (refused) return setProblem(refused);
    run(() => saveWallpaper(file));
  };
  return (
    <div className="settings-row factory-wallpaper-setting">
      <span className="settings-label">
        <span id={`${id}-label`}>Factory wallpaper</span>
        <span id={`${id}-description`} className="sr-only">
          An image behind the Factory page. It stays in this browser and is never uploaded.
        </span>
      </span>
      <div className="factory-wallpaper-controls">
        {wallpaper && (
          <img className="factory-wallpaper-preview" src={wallpaper} alt="Current wallpaper" />
        )}
        <AppButton
          variant="secondary"
          className="small"
          disabled={busy}
          aria-describedby={`${id}-description`}
          onClick={() => fileInput.current?.click()}
        >
          {wallpaper ? "Replace Image" : "Choose Image"}
        </AppButton>
        <AppButton
          variant="quiet"
          className="small"
          disabled={busy || !wallpaper}
          onClick={() => run(removeWallpaper)}
        >
          Remove
        </AppButton>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          hidden
          aria-labelledby={`${id}-label`}
          onChange={(event) => {
            choose(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
      {problem && (
        <p className="factory-wallpaper-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
