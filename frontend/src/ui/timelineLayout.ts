/** Reserve a dot and a gap for neighbors. Stack collisions locally instead of
 * pushing a dense run arbitrarily far past its tick. */
export function timelineLayout<T extends { start: number; end: number }>(
  items: T[],
  cols: number,
  first = 0,
  insetEnd = 0,
) {
  const end = cols - insetEnd;
  const bars = [...items]
    .sort((a, b) => a.start - b.start)
    .map((item) => {
      const start = Math.max(first, Math.min(end - 1, Math.round(item.start * cols)));
      return { item, start, left: start, right: Math.min(end, Math.round(item.end * cols)), lane: 0 };
    });
  let limit = end - 1;
  for (let i = bars.length - 1; i >= 0; i--) {
    const bar = bars[i];
    bar.left = Math.max(first, bar.start - 2, Math.min(limit, bar.start));
    limit = bar.left - 2;
  }
  let lanes = 1;
  let through = -1;
  let previous: (typeof bars)[number] | undefined;
  for (const bar of bars) {
    if (previous && bar.left <= through) {
      const left = Math.max(previous.left + 2, bar.left);
      if (left >= end || left > bar.start + 2 || previous.item.end > bar.item.start) {
        bar.lane = previous.lane + 1;
        lanes = Math.max(lanes, bar.lane + 1);
        bar.left = Math.max(previous.left, bar.start);
      } else {
        bar.left = left;
        bar.lane = previous.lane;
        previous.right = Math.min(previous.right, left - 1);
      }
    }
    bar.right = (bar.item.end - bar.item.start) * cols < 1 ? bar.left + 1 : Math.max(bar.left + 1, bar.right);
    through = Math.max(through, bar.right);
    previous = bar;
  }
  return { bars, lanes };
}
