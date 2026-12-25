import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  type ApplicationClient,
  type DetailFrame,
  type DetailRequest,
  type DetailScope,
  detailScopeKey,
  type FileDirectory,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { useConnectionState } from "./connection-state.js";
import { startDetailStream } from "./detail-stream.js";
import { errorMessage } from "./error-message.js";
import { FileBrowserState, useKeptPreview } from "./file-browser-state.js";
import type { FileBrowser } from "./files.js";
import type { ShownSnapshot } from "./shown-view.js";

const emptyDirectories: FileDirectory[] = [];

export function relayFileRoots(snapshot: ShownSnapshot | undefined) {
  const relay =
    snapshot?.chat.kind === "relay"
      ? snapshot.chat
      : snapshot?.chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
  if (!relay?.conversationId || relay.generation === undefined) return [];
  const targets = new Map(
    snapshot?.runs.flatMap((run) =>
      run.relay &&
      run.relay.conversationId === relay.conversationId &&
      run.relay.generation === relay.generation
        ? [[run.relay.targetId, run.relay.cwd] as const]
        : [],
    ),
  );
  return [
    {
      path: "workspace",
      label: relay.customAgentId ? `${relay.title} workspace` : "Relay workspace",
    },
    ...[...targets].map(([id, cwd]) => ({ path: `target:${id}`, label: `Target: ${cwd}` })),
  ];
}

export function relayFileScope(
  snapshot: ShownSnapshot | undefined,
  root: string,
): DetailScope | undefined {
  const relay =
    snapshot?.chat.kind === "relay"
      ? snapshot.chat
      : snapshot?.chats.find((chat) => chat.kind === "relay" && !chat.customAgentId);
  if (!relay?.conversationId || relay.generation === undefined) return;
  if (root === "workspace")
    return {
      kind: "conversation",
      conversationId: relay.conversationId,
      generation: relay.generation,
    };
  if (!relayFileRoots(snapshot).some((choice) => choice.path === root)) return;
  return {
    kind: "target",
    targetId: root.slice("target:".length),
    conversationId: relay.conversationId,
    generation: relay.generation,
  };
}

/** Opening Files explicitly chooses a Relay root; project navigation never supplies it. */
export function useRelayFiles(
  api: ApplicationClient,
  snapshot: ShownSnapshot | undefined,
  root: string,
  enabled: boolean,
  active: boolean,
  preview: string | null,
  setRoot: (root: string) => void,
): FileBrowser {
  const { connected, epoch } = useConnectionState();
  const scope = relayFileScope(snapshot, root);
  const key = scope ? detailScopeKey(scope) : `unavailable:${root}`;
  const owner = useMemo(() => new FileBrowserState(key), [key]);
  // Retain Explorer state, release the bounded main-process view on deactivation or disconnect.
  const subscribed = enabled && active && connected;
  const registration = useMemo(
    () => ({ api, key, subscribed, epoch }),
    [api, key, subscribed, epoch],
  );
  useLayoutEffect(() => {
    owner.activate();
    return () => owner.dispose();
  }, [owner]);
  const state = useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  const [connection, setConnection] = useState<{
    registration: typeof registration;
    request: DetailRequest;
    frame: DetailFrame;
  }>();
  const sequence = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: key canonically includes the complete scope; snapshot/selection changes never replace an unchanged root.
  useEffect(() => {
    if (!subscribed || !scope || !api.setRelayFileContext || !api.subscribeDetails) return;
    setConnection(undefined);
    const request = { scope, subscriptionId: randomId() };
    let alive = true;
    const stop = startDetailStream(
      api,
      request,
      (frame) => {
        if (alive) setConnection({ registration, request, frame });
      },
      (message) => {
        if (alive) owner.setError(message);
      },
    );
    return () => {
      alive = false;
      stop();
    };
  }, [api, key, subscribed, owner, registration]);
  const current = subscribed && connection?.registration === registration ? connection : undefined;
  const requestId = current?.frame.closed === false ? current.request.subscriptionId : undefined;
  const directories =
    preview !== null
      ? [""]
      : [
          "",
          ...state.expanded.filter((path) =>
            path
              .split("/")
              .slice(0, -1)
              .every((_, index) =>
                state.expanded.includes(
                  path
                    .split("/")
                    .slice(0, index + 1)
                    .join("/"),
                ),
              ),
          ),
        ];
  const requestJson = JSON.stringify({ active, directories, preview });
  useEffect(() => {
    if (!requestId) return;
    let alive = true;
    owner.setError("");
    void api
      .setRelayFileContext({
        subscriptionId: requestId,
        sequence: ++sequence.current,
        ...(JSON.parse(requestJson) as {
          active: boolean;
          directories: string[];
          preview: string | null;
        }),
      })
      .catch((cause: unknown) => {
        if (alive) owner.setError(errorMessage(cause));
      });
    return () => {
      alive = false;
    };
  }, [api, requestId, requestJson, owner]);
  const payload =
    current && !current.frame.closed && current.frame.payload.kind !== "project"
      ? current.frame.payload
      : undefined;
  const files =
    payload?.files && payload.files.context.subscriptionId === requestId ? payload.files : null;
  const matching =
    files &&
    files.context.sequence === sequence.current &&
    JSON.stringify({
      active: files.context.active,
      directories: files.context.directories,
      preview: files.context.preview,
    }) === requestJson;
  const polling = payload?.filePolling;
  const kept = useKeptPreview(owner, preview, active && matching ? files?.preview : null);
  // A tab or panel switch ends the stream; the tree keeps its last rows until the next frame.
  const listed = files?.directories;
  useEffect(() => {
    if (listed) owner.keepDirectories(listed);
  }, [owner, listed]);
  return {
    subscriptionId: requestId,
    root,
    preview,
    kept,
    selectedFile: state.selected,
    expanded: state.expanded,
    setExpanded: owner.setExpanded,
    files: active && matching ? files : null,
    directories: listed ?? owner.keptDirectories() ?? emptyDirectories,
    roots: relayFileRoots(snapshot),
    setRoot,
    selectFile: owner.selectFile,
    error:
      state.error ||
      polling?.lastError ||
      (enabled && !scope ? "This Relay file root is no longer available." : ""),
    loading: !!scope && active && (!matching || polling?.status === "polling"),
    workspace: key,
  };
}
