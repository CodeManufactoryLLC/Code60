import type {
  DesktopRun,
  FileContext,
  FileSnapshot,
  GitReadiness,
  SequencedEvent,
  WorktreeListing,
} from "../bridge/index.js";
import type { Orchestrator, TaskLoop, Workspace } from "../core/index.js";
import type { ChatStore } from "./chat-store.js";
import type { ConversationCoordinator } from "./conversation-coordinator.js";
import type { ConversationReplies } from "./conversation-replies.js";
import type { GitSetup } from "./git-setup.js";
import type { MessageQueueState } from "./message-queue.js";
import type { ProjectHost, ProjectRuntime } from "./project-host.js";
import type { ReviewStore } from "./reviews.js";

/** Subscriptions of one live batch of project runs. */
export interface HostBatch {
  active: boolean;
  /** When the batch was activated (epoch milliseconds), for the worker slots view. */
  startedAt?: number;
  /**
   * A batch the person started directly: its own limit on active runs (`parallel`, or
   * `maxParallel` without it). Absent for a chat's workers, which count against the chat.
   */
  limit?: number;
  disposers: (() => void)[];
}

/**
 * Everything one open project instance owns in memory. Host facades name the fields
 * they read with `Pick<ProjectState, ...>` so their reach into a project stays visible.
 */
export interface ProjectState {
  workspace: Workspace | undefined;
  batches: Map<Orchestrator, HostBatch>;
  history: DesktopRun[];
  events: SequencedEvent[];
  pending: SequencedEvent[];
  replies: Map<string, ConversationReplies>;
  warnings: string[];
  worktrees: WorktreeListing | null;
  fileContext: FileContext | null;
  files: FileSnapshot | null;
  chatKey: string;
  chatStore: ChatStore | undefined;
  chatRegistryLoaded: boolean;
  reviews: ReviewStore | undefined;
  tasks: TaskLoop | undefined;
  taskOperation: { reviewId: string; abort: AbortController; done: Promise<void> } | undefined;
  gitState: GitReadiness | undefined;
  gitSetup: GitSetup | undefined;
  gitOperation: boolean;
  gitSetupEpoch: number;
  reviewCaptures: Map<string, boolean>;
  conversations: ConversationCoordinator;
  /** Human replies waiting for each project worker's turn to end, by run ID. */
  workerQueues: Map<string, MessageQueueState>;
  launchEpoch: number;
  detailRevision: number;
}

/** One open project instance and the state it owns. */
export type ProjectOwner = ProjectRuntime<ProjectState>;

/** The registry of open project instances. */
export type Projects = ProjectHost<ProjectState>;
