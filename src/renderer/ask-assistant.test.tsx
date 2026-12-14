import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AskAssistant } from "./ask-assistant.js";
import { AskStore, AskStoreContext } from "./ask-store.js";

describe("AskAssistant", () => {
  it("renders nothing where the page puts it", () => {
    const store = new AskStore();
    const html = renderToStaticMarkup(
      <AskStoreContext.Provider value={store}>
        <p>page</p>
        <AskAssistant label="Spec assistant" active>
          <span>ASSISTANT</span>
        </AskAssistant>
      </AskStoreContext.Provider>,
    );
    expect(html).toBe("<p>page</p>");
  });

  it("renders nothing outside the app shell", () => {
    const html = renderToStaticMarkup(
      <AskAssistant label="Spec assistant" active>
        <span>ASSISTANT</span>
      </AskAssistant>,
    );
    expect(html).toBe("");
  });
});
