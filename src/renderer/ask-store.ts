import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import type { ChatPage } from "../bridge/index.js";

/** What the shown page tells the one assistant: what the person is looking at. */
export interface AskPage {
  /** Shown above the composer, such as "Spec: JSON output". */
  label: string;
  /** Sent with each message, so the assistant knows what "this" means. */
  page: ChatPage;
  /** The spec whose chat the drawer shows for this page, such as the spec a build builds. */
  specId?: string | undefined;
}

export interface AskState {
  open: boolean;
  /** The page the person is looking at, while that page offers one. */
  page: AskPage | undefined;
  /**
   * The chat the person picked in the drawer's menu: Relay or a spec's Work Owner, by its
   * conversation ID. Undefined shows the page's own chat: the spec's Work Owner on a spec, else
   * Relay.
   */
  chat?: string | undefined;
}

/**
 * The Ask drawer's state, shared by the header, the shortcut, the drawer and the pages. A page
 * offers what the person is looking at, and the latest offer shows: the drawer shows the spec's
 * chat on a spec and Relay elsewhere, until the person picks another chat from its menu.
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

  /** Shows `chat` in the drawer, or with undefined the page's own chat, until the page changes. */
  choose(chat: string | undefined): void {
    if (chat !== this.state.chat) this.update({ chat });
  }

  /** Offers a page until the returned function withdraws it. The latest offer shows. */
  offer(page: AskPage): () => void {
    const id = this.nextOffer++;
    this.offers.push({ id, page });
    // Another page shows its own chat again.
    this.update({ page, chat: undefined });
    return () => {
      const index = this.offers.findIndex((entry) => entry.id === id);
      if (index < 0) return;
      this.offers.splice(index, 1);
      this.update({ page: this.offers.at(-1)?.page, chat: undefined });
    };
  }

  private update(change: Partial<AskState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}

/** What identifies an offer: a changed label or page offers it again. */
export function askPageKey(page: AskPage): string {
  return JSON.stringify([page.label, page.page, page.specId ?? null]);
}

/** Offers `page` to the Ask drawer while `active`, again only when what it shows changes. */
export function useAskPage(page: AskPage | undefined, active: boolean): void {
  const store = useAskStore();
  const latest = useRef(page);
  latest.current = page;
  const key = page && active ? askPageKey(page) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the page it describes.
  useEffect(() => {
    const current = latest.current;
    if (!store || !key || !current) return;
    return store.offer(current);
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
