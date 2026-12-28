import type { CredentialStorePort } from "../platform/index.js";
import type { CodebaseWorkerClient } from "./codebase-service.js";
import type { McpAuthenticationPorts } from "./mcp-authentication.js";
import type { McpGatewayPort } from "./mcp-gateway.js";
import type { McpRuntimePorts } from "./mcp-runtime.js";
import type { DesktopPreferences } from "./preferences.js";
import type { OpenProjectDatabase } from "./projects.js";
import type { detectProvider } from "./provider-catalog.js";

/** What the backend that owns an ApplicationHost supplies to it: storage, credentials and ports. */
export interface DesktopStorage {
  /** Opens a chat's private MCP gateway; the gateway module owns the loopback listener. */
  mcpGateway: McpGatewayPort;
  mcpRuntime?: McpRuntimePorts;
  mcpAuthentication?: McpAuthenticationPorts;
  /** OS keychain for the built-in Code60 Agent's OpenRouter key. Omit to disable in-app key entry. */
  providerCredentials?: CredentialStorePort;
  /** OpenRouter key taken from the backend environment at startup; read-only and never stored. */
  openRouterEnvironmentKey?: string | null;
  /** Network boundary of the GitHub integration; defaults to the guarded fetch. */
  githubFetch?: typeof fetch;
  /**
   * The backend runs in a Code60 container (the image's gateway or the development container),
   * so a GitHub sign-in the keychain cannot keep may, with consent, be kept in the container's
   * private storage.
   */
  githubContainerStorage?: boolean;
  ragModelRoot?: string;
  codebaseWorker?: CodebaseWorkerClient;
  /** Enable the application-owned memory integration for this desktop host. */
  memory?: boolean;
  openDatabase: OpenProjectDatabase;
  preferences: DesktopPreferences;
  detectAgent?: typeof detectProvider;
  providerFetch?: typeof fetch;
  providerDownload?: typeof import("./provider-archive.js").downloadProviderArtifact;
  refreshPath?: (signal: AbortSignal) => Promise<void>;
}
