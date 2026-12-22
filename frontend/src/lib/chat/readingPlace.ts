/** A character of the transcript, and how far below the scroller's top its line was. */
export type ReadingPlace = { node: Text; index: number; line: number };

const ROWS = '[data-chat-row], [data-chat-marker]';
const range = document.createRange();

function charRect(node: Text, index: number): DOMRect | undefined {
  range.setStart(node, index);
  range.setEnd(node, index + 1);
  return range.getClientRects()[0];
}

/** The first character of the first line that shows in full. One row can be many screens tall. */
export function readingPlace(el: HTMLElement): ReadingPlace | undefined {
  const edge = el.getBoundingClientRect().top;
  const end = el.lastElementChild!.getBoundingClientRect().top;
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
    let high = node.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      const rect = charRect(node, middle);
      if (rect && rect.top >= line.top - 0.5) high = middle;
      else low = middle + 1;
    }
    // A space where the line wraps can take no room.
    while (low < node.length - 1 && /\s/.test(node.data[low])) low++;
    const rect = charRect(node, low);
    if (rect) return { node, index: low, line: rect.top - edge };
  }
}

/** How far the text has moved down since, unless it's gone. */
export function readingShift(el: HTMLElement, { node, index, line }: ReadingPlace): number | undefined {
  if (!el.contains(node) || index >= node.length) return;
  const rect = charRect(node, index);
  return rect && rect.top - el.getBoundingClientRect().top - line;
}
