// One pixel of extra gutter on each side per pixel scrolled towards the header.
const APPROACH = 24;

/** Follow the leading turn without measuring every row in a long conversation. */
export function trackPinnedPrompt(viewport: HTMLElement, list: HTMLElement) {
  let current: HTMLElement | null = null;
  const update = () => {
    const edge = viewport.getBoundingClientRect().top;
    const turns = list.children;
    // Turn tops stay in document order even when their sticky prompts overlap other rows.
    let low = 0;
    let high = turns.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const turn = turns[mid];
      if (turn && turn.getBoundingClientRect().top < edge + APPROACH) low = mid + 1;
      else high = mid;
    }
    const prompt = turns[low - 1]?.firstElementChild;
    const next = prompt?.hasAttribute("data-sticky-prompt")
      ? prompt.querySelector<HTMLElement>(".user-prompt-text")
      : null;
    const gap = next ? Math.round(next.getBoundingClientRect().top - edge) : APPROACH;
    if (current !== next) current?.style.removeProperty("--prompt-pin");
    current = next;
    current?.style.setProperty(
      "--prompt-pin",
      String(1 - Math.min(APPROACH, Math.max(0, gap)) / APPROACH),
    );
  };
  const resize = new ResizeObserver(update);
  resize.observe(list);
  viewport.addEventListener("scroll", update);
  return () => {
    viewport.removeEventListener("scroll", update);
    resize.disconnect();
    current?.style.removeProperty("--prompt-pin");
  };
}
