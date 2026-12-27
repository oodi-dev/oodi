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
      const left = Math.max(
        bar.left,
        previous.left + previous.minWidth + 1,
        Math.min(previous.end, bar.start, bar.latest),
      );
      if (left > bar.latest) continue;
      // Keep real overlaps. Sub-column overlaps can share a lane once separated.
      if (previous.right >= left && previous.end > bar.start) continue;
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
