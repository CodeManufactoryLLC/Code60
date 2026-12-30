export {
  CAPABILITY_FILE_BYTES,
  capabilityDirectory,
  capabilityFolderLabel,
  checkedCapabilityFile,
  ensureCapabilityRoot,
  listCapabilityFiles,
  moveCapabilityEntry,
  moveCapabilityFile,
  readCapabilityText,
  revealCapability,
  safeFilePart,
  textDigest,
  writeCapabilityText,
} from "./capability-files.js";
export {
  type Code60Paths,
  code60DataChain,
  code60Paths,
  type XdgBaseDirectory,
  xdgHome,
} from "./code60-paths.js";
export { resolveCommand, searchWindowsPath } from "./command.js";
export {
  type CpuTickTotals,
  computeCpuUtilizationPercent,
  readHostCpuTicks,
} from "./cpu-monitor.js";
export type { CredentialStorePort } from "./credential-protocol.js";
export { nativeCredentialStore } from "./credential-store.js";
export {
  DEV_TELEMETRY_CURRENT,
  DEV_TELEMETRY_DEFAULTS,
  DEV_TELEMETRY_ENV,
  DEV_TELEMETRY_FILE,
  type DevTelemetry,
  type DevTelemetryAttributes,
  type DevTelemetryContext,
  type DevTelemetryErrorInfo,
  type DevTelemetryHandle,
  type DevTelemetryRecordInput,
  type DevTelemetrySpan,
  describeError,
  devTelemetry,
  devTelemetryRequested,
  startDevTelemetry,
  telemetryPreview,
} from "./dev-telemetry.js";
export {
  DiagnosticTail,
  diagnosticMessage,
  diagnosticText,
  USER_ERROR_TEXT_BYTES,
  userErrorMessage,
  userErrorText,
} from "./diagnostics.js";
export { computeDiskUsedPercent, readDiskUsedPercent } from "./disk-monitor.js";
export {
  environmentValue,
  mergeSearchPath,
  setEnvironmentPath,
  userHome,
} from "./environment.js";
export {
  bindGuardedTarget,
  captureGuardedRoot,
  discardGuardedStage,
  GuardedFileError,
  type GuardedFileIo,
  type GuardedSnapshot,
  type GuardedTarget,
  guardedFileRevision,
  publishGuardedFile,
  readGuardedFile,
  stageGuardedFile,
  syncGuardedDirectory,
} from "./guarded-file.js";
export {
  type BoundedSizeResult,
  boundedDirectorySize,
  inspectPrivateDirectorySafety,
  type PlatformLocalAddress,
  type PlatformMachineInfo,
  type PrivateDirectoryAudit,
  readMachineInfo,
  readVolumeSpace,
  summarizeProxyEnv,
  type VolumeProbeInput,
  type VolumeProbeResult,
} from "./health-probes.js";
export {
  type AdapterOs,
  type GroupMember,
  type HostOs,
  type HostPlatform,
  hostAdapterFor,
  hostPlatform,
  hostPlatformFor,
  type StoppableProcess,
} from "./host.js";
export {
  createFakeHost,
  type FakeHost,
  type FakeHostOpen,
  type FakeHostOptions,
} from "./host-fake.js";
export {
  absoluteInstallationPath,
  createInstallationParents,
  type FileIdentity,
  installationDirectory,
  installationFileCode,
  installationSnapshot,
  removeOwnedInstallationFile,
  syncInstallationDirectory,
  writeInstallationFile,
} from "./installation-files.js";
export { isPrivateIPv4, primaryPrivateIPv4 } from "./lan-address.js";
export {
  type LoopbackHost,
  listLoopbackListeners,
  parseProcNetTcp,
} from "./loopback-listeners.js";
export {
  type BackendConnection,
  readBackendConnection,
  requestBackendManagement,
} from "./management-client.js";
export {
  hasSpecialBits,
  isExecutableMode,
  newFilePermissions,
  OWNER_WRITE_BIT,
  ownerWritable,
  PERMISSION_BITS,
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_EXECUTABLE_MODE,
  PRIVATE_FILE_MODE,
  permissionBits,
  SHARED_EXECUTABLE_MODE,
  SHARED_FILE_MODE,
  setHandleMode,
  setPathMode,
  setPathModeSync,
  sharedWithOthers,
  withExecutable,
  writableByOthers,
} from "./modes.js";
export {
  checkDnsPublication,
  type GuardedNetworkOptions,
  guardedFetch,
  registerPrivateListener,
} from "./network-policy.js";
export type {
  AppsForPath,
  InstalledApp,
  OpenWithHost,
  OtherApp,
} from "./open-with.js";
export { containedPath, samePath } from "./paths.js";
export {
  acquireLockOwnerLease,
  currentProcessLockOwner,
  fileCode,
  isLockOwnerDead,
  type LockOwnerRecord,
  lockPrivateState,
  parseLockOwnerRecord,
  pruneDeadLiveSockets,
  readLockOwnerFile,
  readPrivateJson,
  verifyPrivatePath,
  writePrivateJson,
} from "./private-state.js";
export { type OwnedProcess, type OwnedProcessOptions, spawnOwnedProcess } from "./process.js";
export { runtimeProcessExists } from "./process-identity.js";
export { type OwnedPty, type SpawnPtyOptions, spawnOwnedPty } from "./pty.js";
export {
  runShellCommand,
  SHELL_OUTPUT_BYTES,
  type ShellCommandOptions,
  type ShellCommandResult,
} from "./shell-command.js";
export {
  appendPrivateFile,
  atomicReplace,
  createPrivateDirectory,
  createPrivateFileSync,
  flushPrivateWrites,
  type PrivateFlush,
  privateDirectory,
  privateDirectorySync,
  renameFile,
  verifyPrivateSync,
  writePrivateFile,
} from "./storage.js";
export { assertSupportedPlatform } from "./support.js";
