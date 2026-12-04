import type { ApplicationClient, OpenRouterKeyState } from "../bridge/index.js";

/** What the row knows: nothing yet, that the status request failed, or the backend's answer. */
export type KeyRowState = "loading" | "failed" | OpenRouterKeyState["status"];
export type EditableKeyStatus = Exclude<OpenRouterKeyState["status"], "environment">;
export interface KeyRowView {
  state: KeyRowState;
  pending: boolean;
  error: string;
}
export const initialKeyRowView: KeyRowView = { state: "loading", pending: false, error: "" };

type KeyRequest = NonNullable<ApplicationClient["openRouterKey"]>;

/**
 * Only a confirmed answer other than "environment" allows the key to be changed here. While the
 * status is unknown, or reading it failed, the backend may be holding an operator's key that it
 * will refuse to change.
 */
export const keyRowEditable = (state: KeyRowState): state is EditableKeyStatus =>
  state !== "loading" && state !== "failed" && state !== "environment";

/** Submit trimmed text. Returns whether anything was submitted; blank input is ignored. */
export function submitKey(
  text: string,
  temporary: boolean,
  onSet: (key: string, temporary: boolean) => void,
): boolean {
  const key = text.trim();
  if (!key) return false;
  onSet(key, temporary);
  return true;
}

/** The key row's behavior without React, so every path can be tested without a browser. */
export function createKeyRowModel(request: KeyRequest, publish: (view: KeyRowView) => void) {
  let view = initialKeyRowView;
  let live = true;
  const set = (next: Partial<KeyRowView>) => {
    view = { ...view, ...next };
    if (live) publish(view);
  };
  const change = async (action: Parameters<KeyRequest>[0]) => {
    // Never send a change the backend has not confirmed it can accept, or two at once.
    if (view.pending || !keyRowEditable(view.state)) return;
    set({ pending: true, error: "" });
    try {
      set({ state: (await request(action)).status, pending: false });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      set({ pending: false, error: message || "Could not update the OpenRouter key. Retry." });
    }
  };
  return {
    /** Ask for the status. A failed request is not an answer about the keychain. */
    load: () => {
      live = true;
      return request({ action: "status" }).then(
        (answer) => set({ state: answer.status }),
        () => set({ state: "failed" }),
      );
    },
    set: (key: string, temporary: boolean) =>
      change({ action: "set", key, ...(temporary ? { temporary: true } : {}) }),
    clear: () => change({ action: "clear" }),
    /** Stop publishing, for example after the row unmounts. */
    dispose: () => {
      live = false;
    },
  };
}
