import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { pullRequestUrl, webLink } from "./web-link.js";

const valid = "https://github.com/acme/app/pull/42";

describe("pullRequestUrl", () => {
  it("returns an https GitHub address for this pull request", () => {
    expect(pullRequestUrl({ number: 42, url: valid })).toBe(valid);
  });

  it("refuses another host", () => {
    expect(pullRequestUrl({ number: 42, url: "https://example.com/acme/app/pull/42" })).toBe(
      undefined,
    );
    expect(
      pullRequestUrl({ number: 42, url: "https://github.com.evil.test/acme/app/pull/42" }),
    ).toBeUndefined();
    expect(pullRequestUrl({ number: 42, url: "https://github.com:8443/acme/app/pull/42" })).toBe(
      undefined,
    );
  });

  it("refuses http", () => {
    expect(pullRequestUrl({ number: 42, url: "http://github.com/acme/app/pull/42" })).toBe(
      undefined,
    );
  });

  it("refuses an address for another pull request or another page", () => {
    expect(pullRequestUrl({ number: 7, url: valid })).toBeUndefined();
    expect(pullRequestUrl({ number: 42, url: `${valid}0` })).toBeUndefined();
    expect(pullRequestUrl({ number: 42, url: "https://github.com/acme/app/issues/42" })).toBe(
      undefined,
    );
    expect(pullRequestUrl({ number: 42, url: `${valid}/files` })).toBeUndefined();
    expect(pullRequestUrl({ number: 42, url: `${valid}?tab=checks` })).toBeUndefined();
  });

  it("refuses an address with credentials", () => {
    expect(
      pullRequestUrl({ number: 42, url: "https://me:secret@github.com/acme/app/pull/42" }),
    ).toBeUndefined();
  });

  it("returns nothing without an address", () => {
    expect(pullRequestUrl(undefined)).toBeUndefined();
    expect(pullRequestUrl({ number: 42 })).toBeUndefined();
    expect(pullRequestUrl({ number: 42, url: "" })).toBeUndefined();
    expect(pullRequestUrl({ number: 42, url: "not a url" })).toBeUndefined();
  });
});

describe("webLink", () => {
  const event = () => ({ preventDefault: vi.fn(), stopPropagation: vi.fn() });

  it("opens the address through the given opener instead of navigating", () => {
    const openLink = vi.fn(async () => true);
    const link = webLink(valid, openLink, "#42");
    expect(renderToStaticMarkup(link)).toContain(`href="${valid}"`);
    const click = event();
    link.props.onClick(click);
    expect(click.preventDefault).toHaveBeenCalled();
    // A plain link, as on the Specs page, lets its click go on.
    expect(click.stopPropagation).not.toHaveBeenCalled();
    expect(openLink).toHaveBeenCalledExactlyOnceWith({ url: valid });
  });

  it("names an isolated link and keeps its click from what surrounds it", () => {
    const openLink = vi.fn(async () => true);
    const link = webLink(valid, openLink, "#42", { label: "Pull request #42", isolated: true });
    expect(renderToStaticMarkup(link)).toContain('aria-label="Pull request #42"');
    const click = event();
    link.props.onClick(click);
    expect(click.preventDefault).toHaveBeenCalled();
    expect(click.stopPropagation).toHaveBeenCalled();
    expect(openLink).toHaveBeenCalledExactlyOnceWith({ url: valid });
  });
});
