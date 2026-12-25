import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  ContentHeaderSlot,
  ContentPageHeader,
  observeContentHeader,
} from "./content-page-header.js";

const callbacks: (() => void)[] = [];
const disconnect = vi.fn();
afterEach(() => {
  vi.unstubAllGlobals();
  callbacks.length = 0;
  disconnect.mockClear();
});

function fixture() {
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
  let hidden = false,
    inert = false,
    pending = false,
    disabled = false;
  const slot = {} as HTMLElement;
  const card = { querySelector: vi.fn(() => slot) };
  const parent = {
    parentElement: null,
    closest: () => (hidden || (inert && !pending) ? parent : null),
  };
  const source = {
    parentElement: parent,
    closest: (selector: string) =>
      selector === "fieldset:disabled" ? (disabled ? parent : null) : card,
  } as unknown as HTMLElement;
  return {
    source,
    slot,
    hide: () => {
      hidden = true;
    },
    inert: () => {
      inert = true;
    },
    pending: () => {
      pending = true;
    },
    disable: () => {
      disabled = true;
    },
  };
}

it("releases hidden/inert owners and preserves the disabled fieldset across a portal", () => {
  const view = fixture(),
    publish = vi.fn();
  const stop = observeContentHeader(view.source, publish);
  expect(publish).toHaveBeenLastCalledWith({ target: view.slot, disabled: false });
  view.disable();
  callbacks[0]?.();
  expect(publish).toHaveBeenLastCalledWith({ target: view.slot, disabled: true });
  view.inert();
  callbacks[0]?.();
  expect(publish).toHaveBeenLastCalledWith({ target: null, disabled: false });
  view.pending();
  callbacks[0]?.();
  expect(publish).toHaveBeenLastCalledWith({ target: view.slot, disabled: true });
  view.hide();
  callbacks[0]?.();
  expect(publish).toHaveBeenLastCalledWith({ target: null, disabled: false });
  stop();
  expect(disconnect).toHaveBeenCalledOnce();
  publish.mockClear();
  callbacks[0]?.();
  expect(publish).not.toHaveBeenCalled();
});

it("keeps separate retained owners in their own card slots", () => {
  const a = fixture(),
    b = fixture(),
    first = vi.fn(),
    second = vi.fn();
  observeContentHeader(a.source, first);
  observeContentHeader(b.source, second);
  expect(first).toHaveBeenLastCalledWith({ target: a.slot, disabled: false });
  expect(second).toHaveBeenLastCalledWith({ target: b.slot, disabled: false });
  a.hide();
  callbacks[0]?.();
  expect(first).toHaveBeenLastCalledWith({ target: null, disabled: false });
  expect(second).toHaveBeenLastCalledWith({ target: b.slot, disabled: false });
});

it("shows a safe title, Carbon Actions MenuButton with divider before danger items, primary CTA, and actionBarItems", () => {
  const title = "<project>";
  const empty = renderToStaticMarkup(
    <ContentPageHeader title={title} ownerKey="a" portal={undefined} />,
  );
  expect(empty).toContain("&lt;project&gt;</span></h2>");
  expect(empty).not.toContain("<button");
  const run = vi.fn();
  const commands = renderToStaticMarkup(
    <ContentPageHeader
      title={title}
      ownerKey="a"
      portal={undefined}
      actionBarItems={<span className="test-utility">Last checked: Never</span>}
      actions={[
        { id: "delete", label: "Delete", danger: true, run },
        { id: "export", label: "Export", disabled: true, reason: "Busy", run },
      ]}
      primaryAction={{ id: "create", label: "Create", run }}
    />,
  );
  expect(commands).toContain("Last checked: Never");
  expect(commands).toContain("cds--menu-button__container");
  expect(commands).toContain(">Actions<");
  expect(commands).toContain("cds--menu-item-divider");
  expect(commands).toContain("cds--menu-item--danger");
  expect(commands).toContain("cds--btn--primary");
  expect(commands).toContain(">Create</button>");
  expect(commands.indexOf("Export")).toBeLessThan(commands.indexOf("Delete"));
  expect(commands.indexOf("Actions")).toBeLessThan(commands.indexOf(">Create</button>"));
  expect(run).not.toHaveBeenCalled();
  expect(renderToStaticMarkup(<ContentHeaderSlot fallback="Sessions" />)).toContain(
    "content-page-header-fallback",
  );
});

it("keeps a named heading when an unavailable page uses its fallback header", () => {
  const html = renderToStaticMarkup(<ContentHeaderSlot fallback="Logs" />);
  expect(html).toContain("<h1");
  expect(html).not.toContain("<img");
  expect(html).toContain('<span class="page-title-text">Logs</span>');
});

it("puts a breadcrumb above the title and the shown item's state beside it", () => {
  const html = renderToStaticMarkup(
    <ContentPageHeader
      title="Inbox alerts"
      as="h1"
      ownerKey="a"
      portal={undefined}
      breadcrumb={<nav aria-label="Page location">Projects</nav>}
      state="Intent needs approval"
    />,
  );
  expect(html).toContain(
    '<div class="content-page-breadcrumb"><nav aria-label="Page location">Projects</nav></div>',
  );
  expect(html).toContain(
    '<div class="content-page-title-group"><h1 class="content-page-title"><span class="page-title-text">Inbox alerts</span></h1><p class="content-page-state">Intent needs approval</p></div>',
  );
  expect(html.indexOf("Projects")).toBeLessThan(html.indexOf("Inbox alerts"));
  // A page without them keeps its plain title.
  const plain = renderToStaticMarkup(
    <ContentPageHeader title="Projects" ownerKey="a" portal={undefined} />,
  );
  expect(plain).not.toContain("content-page-title-group");
  expect(plain).not.toContain("content-page-breadcrumb");
});

it("puts Actions at the far end, or right after the title when asked", () => {
  const html = (actionsBesideTitle: boolean) =>
    renderToStaticMarkup(
      <ContentPageHeader
        portal={undefined}
        ownerKey="page"
        title="Orders"
        actionBarItems={<b>Bar</b>}
        actionsBesideTitle={actionsBesideTitle}
        actions={[{ id: "rename", label: "Rename", run: () => {} }]}
      />,
    );
  const far = html(false);
  expect(far).toContain("cds--menu-button__container");
  expect(far.indexOf("Bar")).toBeLessThan(far.indexOf("Actions"));
  const beside = html(true);
  expect(beside).toContain("cds--overflow-menu");
  expect(beside).not.toContain("cds--menu-button__container");
  expect(beside.match(/<circle /g)).toHaveLength(3);
  expect(beside.match(/>Actions/g)).toHaveLength(1);
  expect(beside.indexOf("Orders")).toBeLessThan(beside.indexOf(">Actions"));
  expect(beside.indexOf(">Actions")).toBeLessThan(beside.indexOf("Bar"));
});
