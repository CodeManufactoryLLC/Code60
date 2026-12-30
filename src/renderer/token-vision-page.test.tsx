import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TokenVisionPage } from "./token-vision-page.js";

const render = (enabled: boolean, colors: { light: string | null; dark: string | null }) =>
  renderToStaticMarkup(
    <TokenVisionPage
      enabled={enabled}
      colors={colors}
      themeColors={{ light: "#43b3ae", dark: "#006861" }}
      onEnabledChange={() => {}}
      onColorChange={() => {}}
    />,
  );

describe("TokenVision page", () => {
  it("offers a color for each color scheme, starting from the theme color", () => {
    const html = render(true, { light: null, dark: "#00aaff" });
    expect(html).toContain("TokenVision");
    expect(html).toContain("Light mode text color");
    expect(html).toContain("Dark mode text color");
    expect(html).toContain('value="#43b3ae"');
    expect(html).toContain('value="#00aaff"');
    expect(html).toContain("#00AAFF");
    expect(html).toContain("Theme color shade");
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(1);
  });

  it("disables the colors while TokenVision is off", () => {
    const html = render(false, { light: "#ff8800", dark: null });
    expect(html).toContain('value="#006861"');
    expect(html.match(/type="color"[^>]*disabled/g)).toHaveLength(2);
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
  });
});
