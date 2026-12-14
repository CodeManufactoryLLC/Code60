import { createHash, randomBytes, scrypt } from "node:crypto";
import {
  type ConfirmationId,
  type McpAuthenticationRequest,
  type McpAuthenticationResponse,
  type McpBackupRequest,
  type McpMovePreviewRequest,
  type McpMoveRequest,
  type McpRecoveryRequest,
  type McpResetRequest,
  type McpResetSelection,
  type McpRestore,
  type McpRuntimeRequest,
  type McpRuntimeResponse,
  type McpSaveRequest,
  type McpSaveText,
  type McpTargetAddress,
  type McpTroubleshootingReport,
  mcpAuthenticationRequestSchema,
  mcpBackupSchema,
  mcpMovePreviewSchema,
  mcpMoveSchema,
  mcpRecoveryRequestSchema,
  mcpResetPreviewSchema,
  mcpResetSchema,
  mcpRestoreSchema,
  mcpRuntimeRequestSchema,
  mcpSaveSchema,
  mcpSaveTextSchema,
  mcpTargetSchema,
  mcpTroubleshootingReportSchema,
  parseMcpManagement,
} from "../bridge/index.js";
import type { McpAuthentication } from "./mcp-authentication.js";
import { CredentialFailure } from "./mcp-credentials.js";
import type { McpManagement } from "./mcp-management.js";
import type { McpRuntime } from "./mcp-runtime.js";

/** Per-process salt for in-memory request fingerprints; never persisted. */
const fingerprintSalt = randomBytes(16);

/**
 * Fingerprint of request text that may contain a secret, used only to detect a reused request ID
 * with different arguments. Uses scrypt so a memory capture cannot cheaply brute-force secrets.
 */
function secretFingerprint(text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(text, fingerprintSalt, 32, (error, key) =>
      error ? reject(error) : resolve(key.toString("hex")),
    );
  });
}

/** What MCP human operations need from the application host that owns them. */
export interface McpOperationsPorts {
  /**
   * Runs one store or runtime step serialized with application lifecycle actions. Scope is
   * explicit in each request, never captured from the selected sidebar owner.
   */
  serialize<T>(operation: () => Promise<T>): Promise<T>;
  /** The gateway's human confirmation port. */
  confirm(presentation: ConfirmationId, detail: string): Promise<boolean>;
  /** True once application shutdown has begun. */
  isClosing(): boolean;
  /** A human-readable owner for a running agent session, when the host knows one. */
  sessionLabel(runId: string): string | undefined;
}

/**
 * Settings → MCP Servers human operations: configuration management, recovery, runtime
 * connections, approvals, troubleshooting and secure authentication. Every request is
 * validated here again, and RAM-only request-ID fingerprints never replay effects.
 */
export class McpOperations {
  constructor(
    private readonly mcp: McpManagement,
    private readonly connectors: McpRuntime,
    private readonly authentication: McpAuthentication | undefined,
    private readonly ports: McpOperationsPorts,
  ) {}

  recovery(value: McpRecoveryRequest) {
    const request = parseMcpManagement(mcpRecoveryRequestSchema, value);
    return this.ports
      .serialize(() => this.mcp.recovery(request))
      .finally(() => this.authentication?.recheckOwners());
  }
  readText(value: McpTargetAddress) {
    const request = parseMcpManagement(mcpTargetSchema, value);
    return this.ports.serialize(() => this.mcp.readText(request));
  }
  saveText(value: McpSaveText) {
    const request = parseMcpManagement(mcpSaveTextSchema, value);
    return this.ports
      .serialize(() => this.mcp.saveText(request))
      .finally(() => this.authentication?.recheckOwners());
  }
  backups(value: McpTargetAddress) {
    const request = parseMcpManagement(mcpTargetSchema, value);
    return this.ports.serialize(() => this.mcp.backups(request));
  }
  previewBackup(value: McpBackupRequest) {
    const request = parseMcpManagement(mcpBackupSchema, value);
    return this.ports.serialize(() => this.mcp.previewBackup(request));
  }
  restore(value: McpRestore) {
    const request = parseMcpManagement(mcpRestoreSchema, value);
    return this.ports
      .serialize(() => this.mcp.restore(request))
      .finally(() => this.authentication?.recheckOwners());
  }
  previewReset(value: McpResetSelection) {
    const request = parseMcpManagement(mcpResetPreviewSchema, value);
    return this.ports.serialize(() => this.mcp.previewReset(request));
  }
  reset(value: McpResetRequest) {
    const request = parseMcpManagement(mcpResetSchema, value);
    return this.ports
      .serialize(() => this.mcp.reset(request))
      .finally(() => this.authentication?.recheckOwners());
  }
  targets() {
    return this.ports.serialize(() => this.mcp.targets());
  }
  read(value: McpTargetAddress) {
    const target = parseMcpManagement(mcpTargetSchema, value);
    return this.ports.serialize(async () => {
      const read = await this.mcp.read(target);
      const approved =
        target.scope === "project" &&
        (await this.connectors.approval(target.targetId, read.revision).catch(() => false));
      for (const row of read.rows) {
        if (approved && row.source.scope === "project") {
          row.approval = "approved";
          row.eligibility = row.enabled ? "eligible" : "disabled";
        }
        const targetId =
          row.source.scope === "project"
            ? row.source.projectId
            : (await this.mcp.targets()).targets.find((t) => t.address.scope === "user")!.address
                .targetId;
        const observed = this.connectors.observation(targetId, row.id, row.source.revision);
        row.observation = {
          authentication: this.connectors.authenticationObservation(
            targetId,
            row.id,
            row.source.revision,
          ),
          connection: observed === "authentication-required" ? "failed" : observed,
        };
      }
      return read;
    });
  }
  save(value: McpSaveRequest) {
    const request = parseMcpManagement(mcpSaveSchema, value);
    return this.ports
      .serialize(() => this.mcp.save(request))
      .finally(() => this.authentication?.recheckOwners());
  }
  previewMove(value: McpMovePreviewRequest) {
    const request = parseMcpManagement(mcpMovePreviewSchema, value);
    return this.ports.serialize(() => this.mcp.preview(request));
  }
  move(value: McpMoveRequest) {
    const request = parseMcpManagement(mcpMoveSchema, value);
    return this.ports
      .serialize(() => this.mcp.move(request))
      .finally(() => this.authentication?.recheckOwners());
  }

  detach(page: string) {
    this.connectors.detach(page);
    this.authentication?.detach(page);
  }
  private readonly authenticationRequests = new Map<
    string,
    { fingerprint: string; result: Promise<McpAuthenticationResponse> }
  >();
  async authenticate(value: unknown, page: string): Promise<McpAuthenticationResponse> {
    const request = parseMcpManagement(mcpAuthenticationRequestSchema, value);
    if (this.ports.isClosing() || !this.authentication)
      throw new Error("Secure MCP authentication is unavailable");
    if ("target" in request)
      await this.ports.serialize(() => this.mcp.authorizeRuntimeAddress(request.target));
    if (!("requestId" in request)) return this.performAuthentication(request, page);
    // RAM-only request replay fingerprint; never persisted or used to verify a password. The
    // request can carry a credential secret, so derive it with a salted password KDF rather than a
    // fast digest. Lookup and insert below stay synchronous after this await.
    const fingerprint = await secretFingerprint(JSON.stringify([request, page]));
    const prior = this.authenticationRequests.get(request.requestId);
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw new Error("Conflicting authentication request ID");
      return prior.result;
    }
    if (this.authenticationRequests.size >= 4096)
      throw new Error(
        "Authentication request limit reached; restart the backend before more requests",
      );
    const result = this.performAuthentication(request, page);
    this.authenticationRequests.set(request.requestId, { fingerprint, result });
    return result;
  }
  private async performAuthentication(
    request: McpAuthenticationRequest,
    page: string,
  ): Promise<McpAuthenticationResponse> {
    const auth = this.authentication!;
    if (request.action === "cancel") {
      auth.cancel(page, request.attemptId);
      return { completed: true };
    }
    if (request.action === "sign-out")
      return auth.signOut({ targetId: request.target.targetId, serverId: request.serverId });
    const current = await this.ports.serialize(() =>
      this.mcp.runtimeTarget(request.target, request.expectedRevision),
    );
    const definition = Object.hasOwn(current.saved.document!.servers, request.serverId)
      ? current.saved.document!.servers[request.serverId]
      : undefined;
    if (!definition) throw new Error("MCP server no longer exists; reload its configuration");
    const validate = async () => {
      if (this.ports.isClosing()) throw new Error("Authentication owner is stopping");
      await this.ports.serialize(() =>
        this.mcp.runtimeTarget(request.target, request.expectedRevision),
      );
      if (
        request.target.scope === "project" &&
        definition.type === "http" &&
        definition.auth.type === "oauth" &&
        !(await this.connectors.approval(request.target.targetId, request.expectedRevision))
      )
        throw new Error(
          "Review and approve the project configuration before OAuth discovery or sign-in",
        );
    };
    const capture = {
      targetId: request.target.targetId,
      serverId: request.serverId,
      revision: request.expectedRevision,
      definition,
      validate,
    };
    if (
      request.action !== "status" &&
      request.target.scope === "project" &&
      definition.type === "http" &&
      definition.auth.type === "oauth" &&
      !(await this.connectors
        .approval(request.target.targetId, request.expectedRevision)
        .catch(() => false))
    )
      throw new Error(
        "Review and approve the project configuration before OAuth discovery or sign-in",
      );
    try {
      if (request.action === "status") return await auth.status(capture, page);
      if (request.action === "preview")
        return await auth.preview(capture, page, request.issuer, request.allowPrivateIssuer);
      if (request.action === "credential-write")
        return await auth.write(
          capture,
          page,
          request.previewId,
          request.reference,
          request.secret,
          request.storage,
          request.requestId,
        );
      if (request.action === "credential-forget")
        return await auth.forget(capture, page, request.previewId, request.reference);
      return await auth.start(capture, page, request.previewId, request.storage);
    } catch (error) {
      if (error instanceof CredentialFailure) throw error;
      throw new Error(
        "MCP authentication failed or is uncertain. Reload and review the configuration, issuer, scopes and registration before trying again. No tool call was replayed and no temporary fallback was used",
      );
    }
  }
  private readonly runtimeRequests = new Map<
    string,
    { fingerprint: string; result: Promise<McpRuntimeResponse> }
  >();
  async runtime(value: unknown, page: string): Promise<McpRuntimeResponse> {
    const request = parseMcpManagement(mcpRuntimeRequestSchema, value);
    if ("target" in request)
      await this.ports.serialize(() => this.mcp.authorizeRuntimeAddress(request.target));
    if (!("requestId" in request) || request.action === "cancel-test")
      return this.performRuntime(request, page);
    // RAM-only request replay fingerprint; never persisted or used to verify a password.
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([request, page]))
      .digest("hex");
    const previous = this.runtimeRequests.get(request.requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error("Conflicting MCP request ID");
      return previous.result;
    }
    if (this.runtimeRequests.size >= 4096)
      throw new Error(
        "MCP runtime request limit reached; restart the backend before more requests",
      );
    const result = this.performRuntime(request, page);
    this.runtimeRequests.set(request.requestId, { fingerprint, result });
    return result;
  }
  private async performRuntime(
    request: McpRuntimeRequest,
    page: string,
  ): Promise<McpRuntimeResponse> {
    if (request.action === "cancel-test") {
      this.connectors.cancelTest(page, request.requestId);
      return { completed: true };
    }
    if (request.action === "enable") {
      const result = await this.ports
        .serialize(() => this.mcp.setEnabled(request))
        .finally(() => this.authentication?.recheckOwners());
      if (result.status === "recovery-required")
        throw new Error("MCP configuration recovery is required; enablement outcome is uncertain");
      return { completed: true };
    }
    if (request.action === "approve" || request.action === "revoke-approval") {
      if (request.target.scope !== "project")
        throw new Error("Only project configuration requires approval");
      await this.ports.serialize(() =>
        this.connectors.approve(
          request.target.targetId,
          request.expectedRevision,
          request.requestId,
          request.action === "approve",
          () => this.mcp.runtimeTarget(request.target, request.expectedRevision),
        ),
      );
      this.authentication?.recheckOwners();
      return { completed: true };
    }
    if (request.action === "verify-cleanup") {
      await this.ports.serialize(() => this.mcp.authorizeRuntimeAddress(request.target));
      const unresolvedCleanup = await this.connectors.verifyCleanup(request.target.targetId);
      return { completed: unresolvedCleanup === 0, unresolvedCleanup };
    }
    if (request.action === "report") {
      return {
        report: await this.ports.serialize(async () => {
          await this.mcp.authorizeRuntimeAddress(request.target);
          const captured = this.connectors
            .status(request.target.targetId)
            .flatMap((session) =>
              session.connectors.filter(
                (connector) => connector.targetId === request.target.targetId,
              ),
            );
          const value: McpTroubleshootingReport = {
            version: 1,
            scope: request.target.scope,
            configuration: "unavailable",
            issues: 0,
            pendingTransactions: 0,
            definitions: 0,
            enabled: 0,
            projectApproval: request.target.scope === "user" ? "not-required" : "not-checked",
            authentication: {
              notChecked: 0,
              notRequired: 0,
              required: 0,
              authenticated: 0,
              failed: 0,
            },
            connections: {
              notTested: 0,
              connecting: 0,
              connected: 0,
              failed: 0,
              disconnected: 0,
              cleanupUnresolved: 0,
              authenticationRequired: 0,
            },
            failures: this.connectors.failureStatus(request.target.targetId),
            unresolvedCleanup: this.connectors.cleanupCount(request.target.targetId),
            capturedInstances: captured.length,
            connectedInstances: captured.filter((connector) => connector.connection === "connected")
              .length,
          };
          const read = await this.mcp.read(request.target).catch(() => undefined);
          if (read) {
            value.configuration = !read.exists ? "missing" : read.document ? "valid" : "invalid";
            value.issues = read.issues.length;
            value.pendingTransactions = read.pendingRecovery.length;
            value.definitions = Object.keys(read.document?.servers ?? {}).length;
            value.enabled = Object.values(read.document?.servers ?? {}).filter(
              (s) => s.enabled,
            ).length;
            if (request.target.scope === "project")
              value.projectApproval = (await this.connectors
                .approval(request.target.targetId, read.revision)
                .catch(() => false))
                ? "approved"
                : "required";
            for (const row of read.rows) {
              const source =
                row.source.scope === "project"
                  ? row.source.projectId
                  : (await this.mcp.targets()).targets.find((t) => t.address.scope === "user")!
                      .address.targetId;
              const auth = this.connectors.authenticationObservation(
                source,
                row.id,
                row.source.revision,
              );
              const authKey = {
                "not-checked": "notChecked",
                "not-required": "notRequired",
                required: "required",
                authenticated: "authenticated",
                failed: "failed",
              } as const;
              value.authentication[authKey[auth]]++;
              const connection = this.connectors.observation(source, row.id, row.source.revision);
              const healthKey = {
                "not-tested": "notTested",
                connecting: "connecting",
                connected: "connected",
                failed: "failed",
                disconnected: "disconnected",
                "cleanup-unresolved": "cleanupUnresolved",
                "authentication-required": "authenticationRequired",
              } as const;
              value.connections[healthKey[connection]]++;
            }
          }
          await this.mcp.authorizeRuntimeAddress(request.target);
          return mcpTroubleshootingReportSchema.parse(value);
        }),
      };
    }
    if (request.action === "status") {
      await this.ports.serialize(() => this.mcp.authorizeRuntimeAddress(request.target));
      const current = await this.ports
        .serialize(() => this.mcp.runtimeTarget(request.target))
        .catch(() => null);
      return {
        sessions: this.connectors.status(request.target.targetId).map((session) => {
          const label = this.ports.sessionLabel(session.runId);
          return label ? { ...session, label } : session;
        }),
        failures: this.connectors.failureStatus(request.target.targetId),
        unresolvedCleanup: this.connectors.cleanupCount(request.target.targetId),
        approved:
          request.target.scope === "user" ||
          Boolean(
            current &&
              (await this.connectors
                .approval(request.target.targetId, current.saved.revision)
                .catch(() => false)),
          ),
      };
    }
    if (request.action === "preview-disconnect") {
      await this.ports.serialize(() => this.mcp.authorizeRuntimeAddress(request.target));
      return this.connectors.review(
        request.target.targetId,
        request.sessionGeneration,
        "disconnect",
        request.serverIds,
        page,
      );
    }
    if (request.action === "reconnect" || request.action === "disconnect") {
      await this.connectors.connectionAction(
        request.target.targetId,
        request.sessionGeneration,
        request.action,
        request.serverIds,
        request.requestId,
        async () => {
          await this.ports.serialize<unknown>(() =>
            request.action === "disconnect"
              ? this.mcp.authorizeRuntimeAddress(request.target)
              : this.mcp.runtimeTarget(request.target, request.expectedRevision),
          );
          await this.connectors.validateReview(
            request.previewId,
            page,
            request.target.targetId,
            request.sessionGeneration,
            request.action,
            request.serverIds,
          );
        },
      );
      return { completed: true };
    }
    const captured = await this.ports.serialize(() =>
      this.mcp.runtimeTarget(
        request.target,
        "expectedRevision" in request ? request.expectedRevision : undefined,
      ),
    );
    if (request.action === "review-approval")
      return {
        approved:
          request.target.scope === "user" ||
          (await this.connectors.approval(request.target.targetId, captured.saved.revision)),
      };
    if (request.action === "test") {
      const definition = captured.saved.document!.servers[request.serverId];
      if (!definition) throw new Error("MCP server no longer exists");
      if (
        request.target.scope === "project" &&
        !(await this.connectors.approval(request.target.targetId, request.expectedRevision))
      )
        throw new Error("Review and approve this project configuration before testing");
      if (
        definition.type === "stdio" &&
        !(await this.ports.confirm(
          "test-mcp",
          "This launches the configured command with its arguments and bindings. Only initialization and tool discovery are performed.",
        ))
      )
        return { connection: "cancelled", tools: 0 };
      await this.ports.serialize(() =>
        this.mcp.runtimeTarget(request.target, request.expectedRevision),
      );
      const result = await this.connectors.test({
        targetId: request.target.targetId,
        serverId: request.serverId,
        revision: request.expectedRevision,
        definition,
        cwd: captured.cwd,
        page,
        requestId: request.requestId,
      });
      this.connectors.noteTest(
        request.target.targetId,
        request.serverId,
        request.expectedRevision,
        result.connection,
      );
      return result;
    }
    const action = request.action.endsWith("reconnect") ? "reconnect" : "disconnect";
    return this.connectors.review(
      request.target.targetId,
      request.sessionGeneration,
      action,
      request.serverIds,
      page,
    );
  }

  async healthSummary(): Promise<{
    targetCount: number;
    unavailableProjects: number;
    recoveryPending: number;
    issueCount: number;
  }> {
    const { targets, unavailableProjects } = await this.targets();
    let recoveryPending = 0;
    let issueCount = 0;
    for (const target of targets) {
      try {
        const read = await this.read(target.address);
        recoveryPending += read.pendingRecovery.length;
        issueCount += read.issues.length;
      } catch {
        issueCount++;
      }
    }
    return {
      targetCount: targets.length,
      unavailableProjects,
      recoveryPending,
      issueCount,
    };
  }
}
