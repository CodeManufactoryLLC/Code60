import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AppSidebar, InSidebar, SidebarSlotContext } from "./app-sidebar.js";

const sidebar = (props: Partial<Parameters<typeof AppSidebar>[0]> = {}) =>
  renderToStaticMarkup(
    <AppSidebar
      hidden={false}
      slot={() => {}}
      connected={undefined}
      services={[]}
      appVersion={undefined}
      database={null}
      onSelect={() => {}}
      onSettingsSectionSelect={() => {}}
      {...props}
    />,
  );

describe("the left sidebar", () => {
  it("holds the chat history slot, shown until the panel button hides it", () => {
    const shown = sidebar();
    expect(shown).toMatch(/^<div id="navigation-sidebar" class="app-sidebar">/);
    expect(shown).toContain('<div class="app-sidebar-history"></div>');
    expect(sidebar({ hidden: true })).toMatch(/^<div id="navigation-sidebar"[^>]*hidden=""/);
  });

  it("shows the backend and service marks at its foot, each leading to its page", () => {
    const html = sidebar({
      connected: true,
      services: [
        { id: "scheduler", label: "Scheduler", state: "up", summary: "Running." },
        { id: "heartbeat", label: "Heartbeat", state: "idle", summary: "Off." },
      ],
    });
    // The dot is a button that leads to Services; the words stay a live region.
    expect(html).toMatch(
      /class="product-navigation-status"><button type="button" class="backend-status" data-tooltip="Backend connected\. Open Services\." data-connected="true">/,
    );
    expect(html.match(/class="backend-status"/g)).toHaveLength(1);
    expect(html).toMatch(
      /class="backend-status".*data-service="scheduler" data-state="up".*data-service="heartbeat" data-state="idle"/,
    );
    expect(html).toContain('data-tooltip="Heartbeat: Off. Open Maintenance."');
    expect(sidebar()).not.toContain("product-navigation-status");
  });

  it("shows the app version at its foot when known", () => {
    expect(sidebar()).not.toContain("product-navigation-version");
    for (const version of ["1.0.0-alpha.1", "v1.0.0-alpha.1"])
      expect(sidebar({ appVersion: version })).toContain(
        '<div class="product-navigation-version" role="note" aria-label="Code60 version">v1.0.0-alpha.1</div></div>',
      );
  });
});

describe("InSidebar", () => {
  it("renders in place where there is no sidebar", () => {
    expect(
      renderToStaticMarkup(
        <InSidebar>
          <span>history</span>
        </InSidebar>,
      ),
    ).toBe("<span>history</span>");
  });

  it("moves its content into the sidebar's slot", async () => {
    const portal = vi.fn(() => null);
    vi.doMock("react-dom", async (original) => ({
      ...(await original<typeof import("react-dom")>()),
      createPortal: portal,
    }));
    vi.resetModules();
    try {
      const fresh = await import("./app-sidebar.js");
      const slot = {} as HTMLElement;
      renderToStaticMarkup(
        <fresh.SidebarSlotContext.Provider value={slot}>
          <fresh.InSidebar>
            <span>history</span>
          </fresh.InSidebar>
        </fresh.SidebarSlotContext.Provider>,
      );
      expect(portal).toHaveBeenCalledWith(expect.anything(), slot);
    } finally {
      vi.doUnmock("react-dom");
      vi.resetModules();
    }
    void SidebarSlotContext;
  });
});
