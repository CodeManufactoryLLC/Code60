import { type ReactNode, useEffect } from "react";
import { createPortal } from "react-dom";
import { assistantSlot, useAskState, useAskStore } from "./ask-store.js";

/**
 * A page's own assistant in the Ask drawer. While `active`, the page offers it; once the drawer
 * shows it, `children` render in the drawer. Nothing renders in place.
 */
export function AskAssistant({
  label,
  active,
  children,
}: {
  label: string;
  active: boolean;
  children: ReactNode;
}) {
  const store = useAskStore();
  const state = useAskState(store);
  useEffect(() => (store && active ? store.offer(label) : undefined), [store, label, active]);
  const slot = assistantSlot(state, label, active);
  return slot ? createPortal(children, slot) : null;
}
