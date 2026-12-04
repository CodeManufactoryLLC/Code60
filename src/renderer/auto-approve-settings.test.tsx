import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AutoApproveSettings,
  autoApprovalSaver,
  saveAutoApproval,
} from "./auto-approve-settings.js";

describe("Auto-Approve settings", () => {
  it("shows the current policy as a labelled switch", () => {
    const html = renderToStaticMarkup(<AutoApproveSettings enabled onChange={async () => {}} />);
    expect(html).toContain(">Auto-Approve<");
    expect(html).toContain("Auto-approve permission requests");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).not.toContain("disabled");
  });

  it("disables the switch until the backend can save the policy", () => {
    const html = renderToStaticMarkup(<AutoApproveSettings enabled={false} />);
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain("disabled");
  });
});

describe("saving auto-approve", () => {
  const recorder = () => {
    const calls: string[] = [];
    return {
      calls,
      status: {
        saving: (value: boolean) => calls.push(`saving:${value}`),
        failed: (value: boolean) => calls.push(`failed:${value}`),
      },
    };
  };

  it("holds the switch while saving and clears any earlier failure", async () => {
    const { calls, status } = recorder();
    const saved: boolean[] = [];
    await saveAutoApproval(
      false,
      async (enabled) => {
        saved.push(enabled);
      },
      status,
    );
    expect(saved).toEqual([false]);
    expect(calls).toEqual(["saving:true", "failed:false", "saving:false"]);
  });

  it("reports a failed save and releases the switch", async () => {
    const { calls, status } = recorder();
    await saveAutoApproval(
      true,
      async () => {
        throw new Error("offline");
      },
      status,
    );
    expect(calls).toEqual(["saving:true", "failed:false", "failed:true", "saving:false"]);
  });

  it("does nothing before the backend can save", async () => {
    const { calls, status } = recorder();
    await saveAutoApproval(true, undefined, status);
    expect(calls).toEqual([]);
  });

  it("binds the backend call only once the snapshot is ready", async () => {
    const saved: boolean[] = [];
    const api = {
      setOrchestrationAutoApproval: async (enabled: boolean) => {
        saved.push(enabled);
      },
    };
    expect(autoApprovalSaver(api, false)).toBeUndefined();
    await autoApprovalSaver(api, true)?.(false);
    expect(saved).toEqual([false]);
  });
});
