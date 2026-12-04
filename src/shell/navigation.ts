/** Where the shell lets a navigation or new-window request go. */
export type NavigationDecision = "app" | "external" | "deny";

const MAX_URL_LENGTH = 2048;

/**
 * Decides one navigation target (KB-ARCH-008 section 2.6). Only the backend's own origin loads in
 * the window. A plain web link opens in the user's browser. Everything else is refused: other
 * schemes, links carrying credentials, and malformed or oversized values.
 */
export function navigationDecision(appOrigin: string, target: string): NavigationDecision {
  if (typeof target !== "string" || target.length === 0 || target.length > MAX_URL_LENGTH)
    return "deny";
  // Reject control characters, whitespace and backslashes before the URL parser can normalize them.
  for (const character of target) {
    const code = character.charCodeAt(0);
    if (code <= 0x20 || code === 0x7f || character === "\\") return "deny";
  }
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return "deny";
  }
  if (url.username !== "" || url.password !== "") return "deny";
  if (url.origin === appOrigin) return "app";
  return url.protocol === "https:" || url.protocol === "http:" ? "external" : "deny";
}

/** Permissions the window may use, and only on the backend's own origin. */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(["clipboard-sanitized-write"]);

/** Whether a permission request from `requestingOrigin` is granted. Everything else is refused. */
export function permissionGranted(
  appOrigin: string,
  requestingOrigin: string,
  permission: string,
): boolean {
  let origin: string;
  try {
    origin = new URL(requestingOrigin).origin;
  } catch {
    return false;
  }
  return origin === appOrigin && ALLOWED_PERMISSIONS.has(permission);
}
