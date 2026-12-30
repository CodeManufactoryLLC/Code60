import { createRoot } from "react-dom/client";
import { watchSpotlights } from "./agent-activity.js";
import { applySavedAppearance } from "./app-preferences.js";
import { BrowserApp } from "./browser-app.js";
import { rendererTelemetry } from "./dev-telemetry.js";
import { watchTitleBarArea } from "./title-bar-area.js";
import { startupFontsLoaded } from "./typography.js";
import "@fontsource/ibm-plex-sans/300.css";
import "@fontsource/ibm-plex-sans/300-italic.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/400-italic.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/ibm-plex-sans/700-italic.css";
import "@fontsource/ibm-plex-serif/400.css";
import "./fonts/oxanium/oxanium.css";
import "./style.css";
import "./carbon/application.scss";
import "./carbon/chat.scss";
import "./carbon/health-check.scss";
import "./carbon/github.scss";
import "./carbon/heartbeat.scss";
import "./carbon/debugger.scss";
import "./carbon/usage.scss";
import "./carbon/mission-control.scss";
import "./carbon/vector-search.scss";
import "./carbon/projects.scss";
import "./carbon/chat-tabs.scss";
import "./carbon/campaigns.scss";
import "./carbon/inbox.scss";
import "./carbon/ask.scss";
import "./carbon/worker-slots.scss";
import "./carbon/interaction.scss";

// The first frame has the saved appearance, the window controls' insets and the bundled faces.
const page = document.documentElement;
page.classList.add("carbon-app");
applySavedAppearance(localStorage, page, matchMedia("(prefers-color-scheme: dark)").matches);
watchTitleBarArea(window, page.style);
watchSpotlights(document);
/** The wait for the startup fonts; none where the browser cannot load fonts, so it never hangs. */
function startupFonts(): Promise<void> {
  try {
    return document.fonts ? startupFontsLoaded(document.fonts) : Promise.resolve();
  } catch {
    return Promise.resolve();
  }
}
const root = document.getElementById("root");
if (root)
  void startupFonts().then(() =>
    createRoot(root, rendererTelemetry.reactRootOptions()).render(<BrowserApp />),
  );
