import { createContext, useContext, useSyncExternalStore } from "react";

/** What the Ask drawer shows: the page's own assistant, or Relay. */
export type AskView = "assistant" | "relay";

export interface AskState {
  open: boolean;
  view: AskView;
  /** The assistant the shown page offers, such as "Spec assistant"; undefined when none. */
  assistant: string | undefined;
  /** Where the page's assistant renders, once the drawer shows it. */
  slot: HTMLElement | null;
}

/**
 * The Ask drawer's state, shared by the header, the shortcut, the drawer and the pages that offer
 * an assistant in it. A page offers its assistant while it shows; the drawer opens on that
 * assistant, and the person can switch to Relay.
 */
export class AskStore {
  private state: AskState = { open: false, view: "relay", assistant: undefined, slot: null };
  private readonly offers: { id: number; label: string }[] = [];
  private nextOffer = 0;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly snapshot = () => this.state;

  /** Opens the drawer on the offered assistant, else on Relay; closing keeps nothing. */
  setOpen(open: boolean): void {
    if (open === this.state.open) return;
    this.update({ open, view: this.state.assistant ? "assistant" : "relay" });
  }

  toggle(): void {
    this.setOpen(!this.state.open);
  }

  /** Opens the drawer on the offered assistant, as a page does when it starts one. */
  showAssistant(): void {
    this.update({ open: true, view: "assistant" });
  }

  setView(view: AskView): void {
    if (view !== this.state.view) this.update({ view });
  }

  /** The drawer's ref callback for its slot; one function, so React calls it only on changes. */
  readonly setSlot = (slot: HTMLElement | null): void => {
    if (slot !== this.state.slot) this.update({ slot });
  };

  /** Offers an assistant until the returned function withdraws it. The latest offer shows. */
  offer(label: string): () => void {
    const id = this.nextOffer++;
    this.offers.push({ id, label });
    this.update({ assistant: label });
    return () => {
      const index = this.offers.findIndex((entry) => entry.id === id);
      if (index < 0) return;
      this.offers.splice(index, 1);
      const assistant = this.offers.at(-1)?.label;
      this.update(assistant ? { assistant } : { assistant: undefined, view: "relay" });
    };
  }

  private update(change: Partial<AskState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}

/** Where a page's assistant renders: the drawer's slot while the drawer shows it, else nowhere. */
export function assistantSlot(state: AskState, label: string, active: boolean): HTMLElement | null {
  return active && state.open && state.view === "assistant" && state.assistant === label
    ? state.slot
    : null;
}

export const AskStoreContext = createContext<AskStore | undefined>(undefined);

/** The app's Ask store; undefined outside the app shell. */
export const useAskStore = () => useContext(AskStoreContext);

const closed: AskState = { open: false, view: "relay", assistant: undefined, slot: null };
const noStore = () => () => {};

/** The Ask drawer's state, read again whenever it changes. */
export function useAskState(store: AskStore | undefined): AskState {
  return useSyncExternalStore(
    store?.subscribe ?? noStore,
    store?.snapshot ?? (() => closed),
    store?.snapshot ?? (() => closed),
  );
}
