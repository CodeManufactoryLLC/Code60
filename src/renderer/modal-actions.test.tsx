import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Modal, ModalActions } from "./modal.js";

const actions = (
  <ModalActions>
    <button type="submit">Save memory</button>
  </ModalActions>
);

it("keeps editor actions out of the body until the footer they move to has mounted", () => {
  // The first pass has no footer yet; actions rendered there would mount in the body, then remount
  // in the footer, losing focus and moving the form below them.
  const markup = renderToStaticMarkup(
    <Modal title="Edit memory" busy={false} editorFooter onClose={() => {}}>
      <form>{actions}</form>
    </Modal>,
  );
  expect(markup).toContain("<form></form>");
  expect(markup).not.toContain("Save memory");
});

it("renders actions in place outside an editor modal", () => {
  expect(renderToStaticMarkup(<form>{actions}</form>)).toBe(
    '<form><button type="submit">Save memory</button></form>',
  );
});
