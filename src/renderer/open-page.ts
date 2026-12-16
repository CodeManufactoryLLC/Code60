import { createContext, useContext } from "react";
import type { RenderedPageId } from "./navigation.js";

/**
 * Opens another page from anywhere in the app, so an error that names a page can link to it.
 * Absent outside the app shell (tests, the connect screen), where callers show no link.
 */
export const OpenPageContext = createContext<((page: RenderedPageId) => void) | undefined>(
  undefined,
);

export function useOpenPage() {
  return useContext(OpenPageContext);
}

/** The workflow to show, on the Building tab of the spec it builds. */
export type WorkflowTarget = { workflowId: string };

/** Opens the spec a workflow builds, on its Building tab; absent outside the app shell. */
export const OpenWorkflowContext = createContext<((target: WorkflowTarget) => void) | undefined>(
  undefined,
);

export function useOpenWorkflow() {
  return useContext(OpenWorkflowContext);
}

/** Opens a chat by its run ID; absent outside the app shell. */
export const OpenChatContext = createContext<((chatId: string) => void) | undefined>(undefined);

export function useOpenChat() {
  return useContext(OpenChatContext);
}
