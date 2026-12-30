import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/renderer/style.css";
import "../../src/renderer/carbon/application.scss";
import "../../src/renderer/carbon/chat-tabs.scss";
import {
  useWorkspaceFiles,
  type WorkspaceSource,
} from "../../src/renderer/campaigns/workspace-browser.js";
import { ChatSidecarStrip, sidecarChoiceAction } from "../../src/renderer/chat-sidecar.js";
import { FilePanel } from "../../src/renderer/file-panel.js";
import {
  activeSidecarTab,
  emptyFileTabs,
  type FileTabAction,
  sidecarChoicesFor,
  updateFileTabs,
  workspacePairAction,
} from "../../src/renderer/file-tabs.js";
import type { FileBrowser } from "../../src/renderer/files.js";

const campaign: WorkspaceSource = {
  key: "orders",
  title: "Orders",
  version: 1,
  async list() {
    return [{ path: "workspace-only.txt", directory: false, modified: "" }];
  },
  async read(path) {
    if (path !== "workspace-only.txt") throw new Error("Unknown workspace file");
    return { path, text: "CAMPAIGN", modified: "", digest: "fixture" };
  },
};

// Supply a fixed project snapshot and change only the campaign source on the mounted panel.
function Sidecar() {
  const [available, setAvailable] = useState(true);
  const [tabs, setTabs] = useState(() =>
    updateFileTabs(emptyFileTabs(), workspacePairAction({ type: "workspace" })),
  );
  const act = (action: FileTabAction) =>
    setTabs((state) => updateFileTabs(state, available ? workspacePairAction(action) : action));
  const selected = activeSidecarTab(tabs);
  const browser = useWorkspaceFiles(
    available ? campaign : undefined,
    selected?.kind === "workspace" || selected?.kind === "workspace-file",
    selected?.kind === "workspace-file" ? selected.path : null,
  );
  const path = "repo-only.txt";
  const project: FileBrowser = {
    root: "shop",
    roots: [{ path: "shop", label: "Project: shop" }],
    workspace: "shop",
    preview: selected?.kind === "file" ? selected.path : null,
    selectedFile: null,
    expanded: [],
    setExpanded() {},
    selectFile() {},
    error: "",
    loading: false,
    directories: [
      {
        path: "",
        entries: [{ path, name: path, kind: "file" }],
        error: null,
        truncated: false,
      },
    ],
    files: {
      directories: [],
      preview: { path, text: "PROJECT", size: 7, modifiedAt: null, error: null },
    },
  };
  return (
    <>
      <button type="button" onClick={() => setAvailable(!available)}>
        {available ? "Remove source" : "Restore source"}
      </button>
      <ChatSidecarStrip
        projectFiles
        tabs={tabs}
        onAction={act}
        choices={sidecarChoicesFor(available)}
        onChooseNew={(choice) => act(sidecarChoiceAction(choice, undefined))}
      />
      <FilePanel
        active
        open
        tabs={tabs}
        onAction={act}
        onOpenProject={() => {}}
        browser={project}
        workspace={available ? { browser } : undefined}
      />
    </>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<Sidecar />);
