// Open the email-verified connection before the application bundle loads.
// The socket carries no credentials until the gateway client takes it over.
if (location.protocol === "https:" && location.hostname.endsWith(".trycloudflare.com")) {
  window.code60DesktopLink = new WebSocket("wss://" + location.host + "/api/live");
  // Module preloads populate the tab's module map even when HTTP caching is off.
  for (const path of (document.currentScript.dataset.workspace || "").split(" ")) {
    if (!path) continue;
    const link = document.createElement("link");
    link.rel = path.endsWith(".css") ? "stylesheet" : "modulepreload";
    link.crossOrigin = "anonymous";
    link.href = "./" + path;
    document.head.append(link);
  }
}
