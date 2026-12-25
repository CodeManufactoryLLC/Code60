import type {
  ApplicationClient,
  MemoryBrowse,
  MemoryPage,
  MemorySnapshot,
} from "../bridge/index.js";

type Api = Pick<ApplicationClient, "memorySnapshot" | "browseMemories">;
interface State {
  page: MemoryPage;
  metadata: MemorySnapshot | undefined;
  pending: boolean;
  /** A page has been read; until then an empty page means not read yet, not no memories. */
  loaded: boolean;
  error: string;
  pageNumber: number;
}
export class MemoriesModel {
  private state: State = {
    page: { records: [], next: null },
    metadata: undefined,
    pending: false,
    loaded: false,
    error: "",
    pageNumber: 1,
  };
  private listeners = new Set<() => void>();
  private active = false;
  private running = false;
  private dirty = false;
  private generation = 0;
  private query: MemoryBrowse = {};
  private previousCursors: (string | undefined)[] = [];
  /** The query the shown page was read for; its cursor belongs to that query alone. */
  private shownQuery: MemoryBrowse | undefined;
  constructor(private api: Api) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
  activate(active: boolean) {
    if (active === this.active) return;
    this.active = active;
    this.generation++;
    if (active) this.refresh();
    else this.update({ pending: false });
  }
  configure(query: MemoryBrowse) {
    this.query = { ...query, cursor: undefined };
    this.previousCursors = [];
    this.generation++;
    this.update({ pageNumber: 1 });
    this.refresh();
  }
  /** The shown page was read for the query now asked for, so its cursor may be followed. */
  private current(): boolean {
    return JSON.stringify(this.shownQuery) === JSON.stringify(this.query);
  }
  next() {
    if (this.state.pending || !this.state.page.next || !this.current()) return;
    this.previousCursors.push(this.query.cursor);
    this.query = { ...this.query, cursor: this.state.page.next };
    this.generation++;
    this.update({ pageNumber: this.previousCursors.length + 1 });
    this.refresh();
  }
  previous() {
    if (this.state.pending || !this.previousCursors.length) return;
    this.query = { ...this.query, cursor: this.previousCursors.pop() };
    this.generation++;
    this.update({ pageNumber: this.previousCursors.length + 1 });
    this.refresh();
  }
  refresh = () => {
    if (!this.active) return;
    this.dirty = true;
    this.update({ pending: true, error: "" });
    if (!this.running) void this.read();
  };
  private async read() {
    this.running = true;
    this.update({ pending: true, error: "" });
    try {
      do {
        this.dirty = false;
        const generation = this.generation;
        const query = this.query;
        try {
          const [metadata, page] = await Promise.allSettled([
            this.api.memorySnapshot(),
            this.api.browseMemories(query),
          ]);
          if (metadata.status === "rejected" || page.status === "rejected")
            throw new Error("Could not read memories.");
          if (this.active && generation === this.generation) {
            this.shownQuery = query;
            this.update({ metadata: metadata.value, page: page.value, loaded: true, error: "" });
          }
        } catch {
          if (this.active && generation === this.generation)
            this.update({
              error: "Memories are unavailable. Retry Refresh memories.",
              // Rows read for another filter or page are not this one's: they go with the error.
              ...(this.current() ? {} : { page: { records: [], next: null } }),
            });
        }
      } while (this.active && this.dirty);
    } finally {
      this.running = false;
      this.update({ pending: false });
    }
  }
}
