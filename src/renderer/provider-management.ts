import { useRef, useState } from "react";
import type {
  AgentSetupSnapshot,
  ApplicationClient,
  CodeModeOffAction,
  ModelDefaultAction,
  ProviderAction,
  SetupBegin,
  Snapshot,
} from "../bridge/index.js";
import { errorMessage } from "./error-message.js";

export function providerActionReasons(
  setup: AgentSetupSnapshot | undefined,
  provider: string,
  pending = false,
) {
  const blocked = pending
    ? "Wait for the provider change to finish"
    : !setup?.management
      ? "Provider management is unavailable"
      : setup.management.blockedReason;
  const membership = setup?.enabled.includes(provider)
    ? null
    : "Connect and verify this provider first";
  // The only connected provider is the primary; it may be disconnected to retry its connection.
  const sole = setup?.enabled.length === 1 && setup.enabled[0] === provider;
  const signsIn = Boolean(
    setup?.providers.find((item) => item.id === provider)?.loginMethods?.length,
  );
  return {
    signIn:
      blocked ??
      membership ??
      (signsIn ? null : "Sign in with this provider's own command, then start a new chat"),
    disconnect:
      provider === setup?.primary && !sole
        ? "Set another provider as primary first"
        : (blocked ?? membership),
    primary:
      provider === setup?.primary
        ? "This is already the primary provider"
        : (blocked ?? membership),
    /** Moving within the order; moving into position 1 makes the provider the primary. */
    move: blocked ?? membership,
  };
}

export function useProviderManagement(api: ApplicationClient, snapshot: Snapshot | undefined) {
  const [request, setRequest] = useState<SetupBegin | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const setup = snapshot?.agentSetup;
  const addReason = !setup
    ? "Provider setup is unavailable"
    : pending
      ? "Wait for the provider change to finish"
      : setup.session
        ? "Finish or cancel provider setup first"
        : setup.providers.every((provider) => setup.enabled.includes(provider.id))
          ? "All supported providers are connected"
          : null;
  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      await operation();
    } catch (cause) {
      setError(errorMessage(cause, "The provider change could not be saved. Retry."));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return {
    mode: request?.mode ?? null,
    /** The connected provider a "reauth" setup signs in to again. */
    provider: request?.mode === "reauth" ? request.provider : null,
    pending,
    error,
    addReason,
    add: () => {
      if (addReason) return;
      setError("");
      setRequest({ mode: setup?.complete ? "add" : "primary" });
    },
    /** Opens provider setup at the sign-in step of a connected provider. */
    signIn: (provider: string) => {
      if (providerActionReasons(setup, provider, inFlight.current).signIn) return;
      setError("");
      setRequest({ mode: "reauth", provider });
    },
    closeSetup: () => setRequest(null),
    act: (request: ProviderAction) => {
      const reasons = providerActionReasons(setup, request.provider, inFlight.current);
      const reason =
        request.type === "disconnect"
          ? reasons.disconnect
          : request.type === "move"
            ? reasons.move
            : reasons.primary;
      if (reason) return;
      return run(() => api.providerAction(request));
    },
    /** Turns Code Mode off or back on for one provider's new sessions. */
    setCodeMode: (request: CodeModeOffAction) =>
      run(async () => {
        if (!api.setCodeModeOff) throw new Error("Could not save Code Mode. Try again.");
        await api.setCodeModeOff(request);
      }),
    clearDefault: (request: ModelDefaultAction) =>
      run(async () => {
        if (!api.modelDefault) throw new Error("Model defaults are unavailable");
        await api.modelDefault(request);
      }),
  };
}
export type ProviderManagement = ReturnType<typeof useProviderManagement>;
