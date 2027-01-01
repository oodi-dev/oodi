import type { TimelineItem } from './Timeline';

const isWait = (item: Span) => item.role === 'waiting' || item.role === 'blocked';

/** Cut only the plotted spans. Each button still describes and opens the whole item. */
export function splitTimelineItems(items: TimelineItem[]): TimelineItem[] {
  const waits = items.filter(isWait).sort((a, b) => a.start - b.start);
  if (!waits.length) return items;
  const work = items.filter((item) => !isWait(item)).flatMap((item) => cutAround(item, waits));
  // Split waits around fully covered targets and instantaneous checks at their original ticks.
  const dots = work.filter((item) => item.start === item.end).sort((a, b) => a.start - b.start);
  return [...work, ...waits.flatMap((wait) => cutAround(wait, dots))];
}

function cutAround(item: TimelineItem, cuts: TimelineItem[]): TimelineItem[] {
  if (item.start === item.end || !cuts.length) return [item];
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
  for (const cut of cuts) {
    if (cut.start >= item.end) break;
    if (cut.end <= start) continue;
    if (cut.start > start) add(cut.start);
    start = cut.end;
  }
  if (start < item.end) add(item.end);
  // Keep a one-dot target when waits cover the entire visible interval.
  if (!parts.length) return [{ ...item, end: item.start, before: false, after: false }];
  return parts;
}

interface Span {
  role?: string;
  start: number;
  end: number;
  before?: boolean;
  after?: boolean;
}

/** Allow two columns of movement, with extra room for inline waits at day edges. */
export function timelineLayout<T extends Span>(items: T[], cols: number) {
  const inset = cols >= 5 ? 2 : 0;
  const bars = [...items]
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .map((item, i, sorted) => {
      // Keep the arrows inside their own button, with at least one column of dots.
      const before = item.before ? inset : 0;
      const after = item.after ? inset : 0;
      const minWidth = before + 1 + after;
      const start = Math.min(cols - 1, Math.round(item.start * cols));
      const end = Math.round(item.end * cols);
      // At midnight, fit a dot and gap on each side of the wait, plus the arrow.
      const followsWait = i > 0 && isWait(sorted[i - 1]);
      const leading = (sorted[0].before ? inset : 0) + 2;
      const trailing = (sorted[sorted.length - 1].after ? inset : 0) + 2;
      const latest = followsWait ? leading + 2 : isWait(item) ? leading : 0;
      const earliest = isWait(item) ? cols - 1 - trailing : cols;
      return {
        item,
        start,
        end,
        latest: Math.min(cols - minWidth, Math.max(start + 2, latest)),
        earliest: Math.max(0, Math.min(start - 2, earliest)),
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
    const reserved = Math.max(bar.earliest, Math.min(bar.latest, limit - bar.minWidth));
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
