import type { TimelineItem } from './Timeline';

/** Cut only the plotted spans. Each button still describes and opens the whole step. */
export function splitTimelineItems(items: TimelineItem[]): TimelineItem[] {
  const isWait = (item: TimelineItem) => item.role === 'waiting' || item.role === 'blocked';
  const waits = items.filter(isWait).sort((a, b) => a.start - b.start);
  if (!waits.length) return items;
  return items.flatMap((item) => {
    if (isWait(item) || item.role === 'setup' || item.role === 'merge' || item.start === item.end) return [item];
    const parts: TimelineItem[] = [];
    let start = item.start;
    const add = (end: number) => {
      parts.push({
        ...item,
        start,
        end,
        before: start === item.start && item.before,
        after: end === item.end && item.after,
        label: parts.length ? `${item.label}, part ${parts.length + 1}` : item.label,
      });
    };
    for (const wait of waits) {
      if (wait.start >= item.end) break;
      if (wait.end <= start) continue;
      if (wait.start > start) add(wait.start);
      start = wait.end;
    }
    if (start < item.end) add(item.end);
    // Keep a one-dot target when waits cover the entire visible interval.
    if (!parts.length) return [{ ...item, end: item.start, before: false, after: false }];
    return parts;
  });
}

interface Span {
  start: number;
  end: number;
  before?: boolean;
  after?: boolean;
}

/** A dot and a gap between neighbors, with at most two columns of movement. */
export function timelineLayout<T extends Span>(items: T[], cols: number) {
  const inset = cols >= 5 ? 2 : 0;
  const bars = [...items]
    .sort((a, b) => a.start - b.start)
    .map((item) => {
      // Keep the arrows inside their own button, with at least one column of dots.
      const before = item.before ? inset : 0;
      const after = item.after ? inset : 0;
      const minWidth = before + 1 + after;
      const start = Math.min(cols - 1, Math.round(item.start * cols));
      const end = Math.round(item.end * cols);
      return {
        item,
        start,
        end,
        latest: Math.min(cols - minWidth, start + 2),
        minWidth,
        before,
        after,
        left: start,
        right: end,
        lane: 0,
      };
    });

  // Spend the available space to the right first. Only pull a cluster left
  // when its tail would run past the track or too far past its tick.
  let limit = cols;
  for (let i = bars.length - 1; i >= 0; i--) {
    const bar = bars[i];
    // Even across lanes, starts must stay ordered at the day boundary.
    if (i + 1 < bars.length) bar.latest = Math.min(bar.latest, bars[i + 1].latest);
    const earliest = Math.max(0, bar.start - 2);
    const reserved = Math.max(earliest, Math.min(bar.latest, limit - bar.minWidth));
    bar.left = Math.min(bar.start, reserved);
    limit = reserved - 1;
  }

  const tails: typeof bars = [];
  let lastLeft = 0;
  for (const bar of bars) {
    bar.left = Math.max(lastLeft, bar.left);
    bar.lane = tails.length;
    for (const [lane, previous] of tails.entries()) {
      // Keep at least half the preceding bar when making room for a neighbor.
      const keep = Math.max(previous.minWidth, Math.ceil((previous.right - previous.left) / 2));
      const left = Math.max(bar.left, previous.left + keep + 1);
      if (left > bar.latest) continue;
      // At the right edge a shared time rounds to cols, but only starts are clamped.
      if (previous.right >= left && previous.end > bar.start && previous.item.end > bar.item.start) continue;
      previous.right = Math.min(previous.right, left - 1);
      bar.left = left;
      bar.lane = lane;
      break;
    }
    bar.right =
      (bar.item.end - bar.item.start) * cols < 1 ? bar.left + bar.minWidth : Math.max(bar.left + bar.minWidth, bar.end);
    tails[bar.lane] = bar;
    lastLeft = bar.left;
  }
  return { bars, lanes: tails.length };
}
