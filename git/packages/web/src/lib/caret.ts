/**
 * Where a textarea's caret is drawn, from the box's top left corner: a copy
 * of the box's text up to the caret is laid out in a hidden element styled
 * like the box, and the end of that text is where the caret is. For placing
 * a popup under what is being typed.
 */

/** The styles that decide where text wraps and lines fall. */
const COPIED = [
  "boxSizing",
  "width",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "letterSpacing",
  "lineHeight",
  "tabSize",
  "textIndent",
  "textTransform",
  "wordSpacing",
] as const;

export interface CaretPlace {
  /** From the box's left edge, in pixels. */
  readonly left: number;
  /** From the box's top edge to the bottom of the caret's line, in pixels. */
  readonly bottom: number;
}

export function caretPlace(box: HTMLTextAreaElement, position: number): CaretPlace {
  const style = window.getComputedStyle(box);
  const mirror = document.createElement("div");
  for (const name of COPIED) mirror.style[name] = style[name];
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.top = "0";
  mirror.style.left = "-9999px";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  mirror.style.overflow = "hidden";
  mirror.textContent = box.value.slice(0, position);
  const marker = document.createElement("span");
  // Something to measure even at the end of a line.
  marker.textContent = String.fromCharCode(0x200b);
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  try {
    const lineHeight =
      Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.3;
    return {
      left: Math.min(marker.offsetLeft - box.scrollLeft, box.clientWidth),
      bottom: marker.offsetTop - box.scrollTop + lineHeight,
    };
  } finally {
    mirror.remove();
  }
}
