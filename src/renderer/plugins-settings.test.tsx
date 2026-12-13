import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PluginEnabled, PluginId } from "../bridge/index.js";
import { PluginsSettings, pluginSaver, savePlugin } from "./plugins-settings.js";

describe("Plugins settings", () => {
  it("shows one labelled switch per optional plugin with its saved state", () => {
    const html = renderToStaticMarkup(
      <PluginsSettings states={{ openspec: false }} onChange={async () => {}} />,
    );
    expect(html).toContain(">Plugins<");
    expect(html).toContain(">OpenSpec<");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).not.toContain("disabled");
    // Projects, Specs and Factory are part of the core and have no switch.
    for (const core of [">Project Tasks<", ">Specs<", ">Factory<"])
      expect(html).not.toContain(core);
  });

  it("shows each plugin's default and disables the switches until the backend can save", () => {
    const html = renderToStaticMarkup(<PluginsSettings states={undefined} />);
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("disabled");
  });
});

describe("saving a plugin switch", () => {
  const recorder = () => {
    const calls: string[] = [];
    return {
      calls,
      status: {
        saving: (plugin: PluginId | null) => calls.push(`saving:${plugin}`),
        failed: (plugin: PluginId | null) => calls.push(`failed:${plugin}`),
      },
    };
  };
  const request: PluginEnabled = { plugin: "openspec", enabled: false };

  it("holds the switches while saving and clears an earlier failure", async () => {
    const { calls, status } = recorder();
    const saved: PluginEnabled[] = [];
    await savePlugin(
      request,
      async (next) => {
        saved.push(next);
      },
      status,
    );
    expect(saved).toEqual([request]);
    expect(calls).toEqual(["saving:openspec", "failed:null", "saving:null"]);
  });

  it("names the plugin that failed to save and releases the switches", async () => {
    const { calls, status } = recorder();
    await savePlugin(
      request,
      async () => {
        throw new Error("offline");
      },
      status,
    );
    expect(calls).toEqual(["saving:openspec", "failed:null", "failed:openspec", "saving:null"]);
  });

  it("does nothing before the backend can save, then binds the backend call", async () => {
    const { calls, status } = recorder();
    await savePlugin(request, undefined, status);
    expect(calls).toEqual([]);
    const saved: PluginEnabled[] = [];
    const api = {
      setPluginEnabled: async (next: PluginEnabled) => {
        saved.push(next);
      },
    };
    expect(pluginSaver(api, false)).toBeUndefined();
    await pluginSaver(api, true)?.(request);
    expect(saved).toEqual([request]);
  });
});
