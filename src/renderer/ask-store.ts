import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import type { ChatPage } from "../bridge/index.js";

/**
 * A step only the person may take, offered beside the chat by the page they are looking at, such
 * as Approve or Add to Factory queue. Clicking it runs the page's own action.
 */
export interface AskAction {
  id: string;
  label: string;
  disabled?: boolean | undefined;
  /** Why it is disabled, shown as its tooltip. */
  reason?: string | undefined;
  run(): void;
}

/** What the shown page tells the one assistant: what the person is looking at, and its actions. */
export interface AskPage {
  /** Shown above the composer, such as "Spec: JSON output". */
  label: string;
  /** Sent with each message, so the assistant knows what "this" means. */
  page: ChatPage;
  actions: readonly AskAction[];
}

export interface AskState {
  open: boolean;
  /** The page the person is looking at, while that page offers one. */
  page: AskPage | undefined;
}

/**
 * The Ask drawer's state, shared by the header, the shortcut, the drawer and the pages. The
 * drawer always shows the one assistant; a page offers what the person is looking at and the
 * steps only they may take there, and the latest offer shows.
 */
export class AskStore {
  private state: AskState = { open: false, page: undefined };
  private readonly offers: { id: number; page: AskPage }[] = [];
  private nextOffer = 0;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly snapshot = () => this.state;

  setOpen(open: boolean): void {
    if (open !== this.state.open) this.update({ open });
  }

  toggle(): void {
    this.setOpen(!this.state.open);
  }

  /** Offers a page until the returned function withdraws it. The latest offer shows. */
  offer(page: AskPage): () => void {
    const id = this.nextOffer++;
    this.offers.push({ id, page });
    this.update({ page });
    return () => {
      const index = this.offers.findIndex((entry) => entry.id === id);
      if (index < 0) return;
      this.offers.splice(index, 1);
      this.update({ page: this.offers.at(-1)?.page });
    };
  }

  private update(change: Partial<AskState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}

/** What identifies an offer: a changed label, page or action state offers it again. */
export function askPageKey(page: AskPage): string {
  return JSON.stringify([
    page.label,
    page.page,
    page.actions.map((action) => [action.id, action.label, !!action.disabled, action.reason]),
  ]);
}

/**
 * Offers `page` to the Ask drawer while `active`. Actions run the latest handlers the page
 * rendered, so an offer is made again only when what it shows changes.
 */
export function useAskPage(page: AskPage | undefined, active: boolean): void {
  const store = useAskStore();
  const latest = useRef(page);
  latest.current = page;
  const key = page && active ? askPageKey(page) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the page it describes.
  useEffect(() => {
    const current = latest.current;
    if (!store || !key || !current) return;
    return store.offer({
      ...current,
      actions: current.actions.map((action) => ({
        ...action,
        run: () => latest.current?.actions.find((entry) => entry.id === action.id)?.run(),
      })),
    });
  }, [store, key]);
}

export const AskStoreContext = createContext<AskStore | undefined>(undefined);

/** The app's Ask store; undefined outside the app shell. */
export const useAskStore = () => useContext(AskStoreContext);

const closed: AskState = { open: false, page: undefined };
const noStore = () => () => {};

/** The Ask drawer's state, read again whenever it changes. */
export function useAskState(store: AskStore | undefined): AskState {
  return useSyncExternalStore(
    store?.subscribe ?? noStore,
    store?.snapshot ?? (() => closed),
    store?.snapshot ?? (() => closed),
  );
}
