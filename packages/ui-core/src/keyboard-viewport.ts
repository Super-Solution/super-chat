// The room a page really has, and whether an on-screen keyboard is taking some of it.
//
// Android with `interactive-widget=resizes-content` shrinks the layout, so CSS already agrees. Safari on iOS does not:
// the keyboard covers the page, only `visualViewport` shrinks (and may pan down by `offsetTop`), and a composer laid
// out against `dvh` ends up behind the keys. So: watch the visual viewport, and read a big shrink while a text field
// has focus as "the keyboard is open".

export type KeyboardViewport = {
  /** What is visible, in CSS px, pinch zoom taken out. */
  height: number;
  /** How far the browser has panned the visible area down the page. */
  offsetTop: number;
  keyboardOpen: boolean;
};

/** A smaller shrink is browser chrome (an address bar collapsing), not a keyboard. */
const MIN_SHRINK = 120;
const NOT_TYPED_INTO = ["button", "checkbox", "radio", "range", "color", "file", "image", "reset", "submit"];

function typing(el: Element | null): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  const tag = el.tagName.toLowerCase();
  return tag === "textarea" || (tag === "input" && !NOT_TYPED_INTO.includes((el as HTMLInputElement).type));
}

/**
 * Calls `onChange` with the current viewport and again when it changes. Returns the way to stop. Where there is no
 * `visualViewport` (a server, an old browser) it never calls, and the page keeps its CSS.
 */
export function watchKeyboardViewport(
  onChange: (viewport: KeyboardViewport) => void,
  win: Window | undefined = typeof window === "undefined" ? undefined : window,
): () => void {
  const vv = win?.visualViewport;
  if (!win || !vv) return () => {};
  const doc = win.document;
  // The tallest height seen with nothing being typed into: what the screen has without a keyboard.
  let baseline = 0;
  let frame = 0;
  let last = "";

  const read = () => {
    frame = 0;
    const focused = typing(doc.activeElement);
    const zoom = vv.scale || 1;
    const height = vv.height * zoom;
    if (height >= baseline || !focused) baseline = height;
    const next = {
      height: Math.max(0, Math.round(height)),
      offsetTop: zoom > 1.01 ? 0 : Math.max(0, Math.round(vv.offsetTop)),
      keyboardOpen: focused && baseline - height >= MIN_SHRINK,
    };
    const key = `${next.height}:${next.offsetTop}:${next.keyboardOpen}`;
    if (key !== last) {
      last = key;
      onChange(next);
    }
  };
  const schedule = () => {
    if (!frame) frame = win.requestAnimationFrame(read);
  };

  const listeners: [EventTarget, string][] = [
    [vv, "resize"],
    [vv, "scroll"],
    [win, "orientationchange"],
    [doc, "focusin"],
    [doc, "focusout"],
  ];
  for (const [target, type] of listeners) target.addEventListener(type, schedule);
  read();
  return () => {
    if (frame) win.cancelAnimationFrame(frame);
    for (const [target, type] of listeners) target.removeEventListener(type, schedule);
  };
}
