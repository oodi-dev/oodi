import { dotPath, UNLIT, type Dot, type Dots } from './dots';

const HALF = 0.35;

/** Group dots by brightness so even a long plot needs only three paths. */
export function dotPaths(dots: Dots, live = true) {
  const levels = [
    ['unlit', UNLIT],
    ['half', live ? HALF : UNLIT],
    ['lit', live ? 1 : HALF],
  ] as const;
  return levels.map(([level, opacity]) => (
    <path key={level} data-level={level} d={dotPath(dots[level])} strokeOpacity={opacity} />
  ));
}

/** Still marks on small Orbit's five-column grid. */
export function mark(...lit: Dot[]) {
  return dotPaths({ lit, half: [], unlit: [] });
}

export const CHECK = mark([0, 2.5], [1, 3.5], [2, 2.5], [3, 1.5], [4, 0.5]);
export const CROSS = mark([0, 0], [4, 0], [1, 1], [3, 1], [2, 2], [1, 3], [3, 3], [0, 4], [4, 4]);
