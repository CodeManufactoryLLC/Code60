import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { errorMessage, genericErrorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";

describe("errorMessage", () => {
  it("uses the failure's own message without an Error prefix", () => {
    expect(errorMessage(new Error("Could not save job."))).toBe("Could not save job.");
    expect(errorMessage("Plain text")).toBe("Plain text.");
  });

  it("falls back when the failure says nothing", () => {
    expect(errorMessage(new Error("  "), "Could not load.")).toBe("Could not load.");
    expect(errorMessage(undefined)).toBe(genericErrorMessage);
    expect(errorMessage({ message: "not an Error" }, "Fallback.")).toBe("Fallback.");
  });
});

describe("ErrorNotice", () => {
  it("shows a red alert with the message", () => {
    const html = renderToStaticMarkup(<ErrorNotice message="Could not load jobs." />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("cds--inline-notification--error");
    expect(html).toContain("error-notice");
    expect(html).toContain("Could not load jobs.");
    expect(html).not.toContain("cds--inline-notification__title");
  });

  it("adds a title, extra detail and a recovery action without taking focus", () => {
    const html = renderToStaticMarkup(
      <ErrorNotice
        title="Could not load jobs."
        message="The scheduler is not running."
        action={{ label: "Retry", onClick: () => {} }}
        className="jobs-error"
      >
        <span>detail</span>
      </ErrorNotice>,
    );
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("alertdialog");
    expect(html).toContain("cds--actionable-notification--error");
    expect(html).toContain("jobs-error");
    expect(html).toContain(">Retry<");
    expect(html).toContain("The scheduler is not running.");
    expect(html).toContain("<span>detail</span>");
  });

  it("links to the page where the fix is, beside the retry", () => {
    const html = renderToStaticMarkup(
      <ErrorNotice
        message="Could not reach the scheduler."
        action={{ label: "Retry", onClick: () => {} }}
        link={{ label: "Open Services", onClick: () => {} }}
      />,
    );
    expect(html).toContain(">Retry<");
    expect(html).toContain("error-notice-link");
    expect(html).toContain(">Open Services<");
    expect(renderToStaticMarkup(<ErrorNotice message="Plain." />)).not.toContain(
      "error-notice-link",
    );
  });
});
