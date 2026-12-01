import { describe, expect, it } from "vitest";
import { type ConnectionChange, GatewayLifecycle } from "./lifecycle.js";

/** The former independent flags, derived from a lifecycle, to check each gate equals its old form. */
function flags(lifecycle: GatewayLifecycle) {
  return {
    closing: lifecycle.phase === "closing",
    // Closing only ever followed a completed quiesce, so the old quiescing flag stayed true.
    quiescing: lifecycle.phase !== "running",
    preparingUninstall: lifecycle.preparingUninstall,
    transferring: lifecycle.change === "control-transfer",
    changingPairing: lifecycle.change === "pairing-change",
  };
}

function every(): GatewayLifecycle[] {
  const states: GatewayLifecycle[] = [];
  for (const phase of ["running", "quiescing", "closing"] as const)
    for (const change of [undefined, "control-transfer", "pairing-change"] as const)
      for (const preparing of [false, true]) {
        const lifecycle = new GatewayLifecycle();
        if (preparing) lifecycle.beginUninstallPreparation();
        if (change) lifecycle.beginChange(change);
        if (phase !== "running") lifecycle.quiesce();
        if (phase === "closing") lifecycle.close();
        states.push(lifecycle);
      }
  return states;
}

describe("GatewayLifecycle", () => {
  it("starts running with no change or uninstall preparation", () => {
    const lifecycle = new GatewayLifecycle();
    expect([lifecycle.phase, lifecycle.change, lifecycle.preparingUninstall]).toEqual([
      "running",
      undefined,
      false,
    ]);
    expect(lifecycle.busy || lifecycle.stopping || lifecycle.connectionChanged).toBe(false);
  });

  it("matches every gate's original flag condition in every reachable state", () => {
    for (const lifecycle of every()) {
      const f = flags(lifecycle);
      const label = JSON.stringify(f);
      expect(lifecycle.closing, label).toBe(f.closing);
      expect(lifecycle.quiescing, label).toBe(f.quiescing);
      expect(lifecycle.stopping, label).toBe(f.closing || f.quiescing || f.preparingUninstall);
      expect(lifecycle.refusesBrowserApi, label).toBe(f.quiescing || f.changingPairing);
      expect(lifecycle.connectionChanged, label).toBe(
        f.transferring || f.changingPairing || f.quiescing || f.closing,
      );
      expect(lifecycle.busy, label).toBe(
        f.changingPairing || f.transferring || f.quiescing || f.preparingUninstall,
      );
      expect(lifecycle.controlTransferBlocked, label).toBe(
        f.transferring || f.changingPairing || f.preparingUninstall,
      );
    }
  });

  it("allows one connection change at a time and releases only its own", () => {
    const lifecycle = new GatewayLifecycle();
    const end = lifecycle.beginChange("pairing-change");
    for (const next of ["pairing-change", "control-transfer"] satisfies ConnectionChange[])
      expect(() => lifecycle.beginChange(next)).toThrow("overlaps pairing-change");
    end();
    expect(lifecycle.change).toBeUndefined();
    const endTransfer = lifecycle.beginChange("control-transfer");
    end();
    expect(lifecycle.change).toBe("control-transfer");
    endTransfer();
    expect(lifecycle.change).toBeUndefined();
  });

  it("returns to running after a failed quiesce, but never leaves closing", () => {
    const lifecycle = new GatewayLifecycle();
    lifecycle.quiesce();
    lifecycle.quiesce();
    expect(lifecycle.phase).toBe("quiescing");
    lifecycle.resume();
    expect(lifecycle.phase).toBe("running");
    lifecycle.resume();
    expect(lifecycle.phase).toBe("running");
    lifecycle.quiesce();
    lifecycle.close();
    lifecycle.resume();
    lifecycle.quiesce();
    expect(lifecycle.phase).toBe("closing");
  });

  it("overlays uninstall preparation on the phase", () => {
    const lifecycle = new GatewayLifecycle();
    lifecycle.beginUninstallPreparation();
    expect([lifecycle.phase, lifecycle.busy, lifecycle.controlTransferBlocked]).toEqual([
      "running",
      true,
      true,
    ]);
    expect(lifecycle.refusesBrowserApi).toBe(false);
    lifecycle.endUninstallPreparation();
    expect(lifecycle.busy).toBe(false);
  });
});
