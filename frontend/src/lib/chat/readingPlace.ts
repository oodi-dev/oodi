/** A character of the transcript, and how far below the scroller's top its line was. */
export type ReadingPlace = { node: Text; index: number; line: number };

const ROWS = '[data-chat-row], [data-chat-marker]';

function charRect(range: Range, node: Text, index: number): DOMRect | undefined {
  range.setStart(node, index);
  range.setEnd(node, index + 1);
  return range.getClientRects()[0];
}

/** The first character of the first line that shows in full. One row can be many screens tall. */
export function readingPlace(el: HTMLElement): ReadingPlace | undefined {
  const edge = el.getBoundingClientRect().top;
  const end = el.lastElementChild!.getBoundingClientRect().top;
  const range = document.createRange();
  const walker = document.createTreeWalker(
    el.firstElementChild!,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) => {
      if (node instanceof Text) return NodeFilter.FILTER_ACCEPT;
      const { top, bottom, height } = (node as Element).getBoundingClientRect();
      // No height: `display: contents` or hidden, whose text has no lines.
      return height && (height <= 1 || bottom <= edge || top >= end)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_SKIP;
    },
  );
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    range.selectNodeContents(node);
    const line = [...range.getClientRects()].find(({ top, bottom, width }) => width && top >= edge && bottom <= end);
    if (!line || !node.parentElement!.closest(ROWS)) continue;
    // Lines only go down through a node, so this finds the line's first character.
    let low = 0;
    let high = node.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      // WebKit has no box for most of a run of collapsed spaces. The next character that has one tells.
      let probe = middle;
      let rect: DOMRect | undefined;
      while (probe < high && !(rect = charRect(range, node, probe))) probe++;
      if (rect && rect.top < line.top - 0.5) low = probe + 1;
      else high = middle;
    }
    // Nor does a space have to take any room where the line wraps.
    while (low < node.length && /\s/.test(node.data[low])) low++;
    const rect = low < node.length ? charRect(range, node, low) : undefined;
    // After trailing spaces the text goes on elsewhere.
    if (rect && rect.top >= edge && rect.bottom <= end) return { node, index: low, line: rect.top - edge };
  }
}

/** How far the text has moved down since, unless it's gone. */
export function readingShift(el: HTMLElement, { node, index, line }: ReadingPlace): number | undefined {
  if (!el.contains(node) || index >= node.length) return;
  const rect = charRect(document.createRange(), node, index);
  return rect && rect.top - el.getBoundingClientRect().top - line;
}
