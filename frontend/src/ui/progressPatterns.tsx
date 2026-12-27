import { cn } from './cn';
import { UNLIT } from './dotPaths';
import { dotPath, type Dot } from './dots';

export const patterns = {
  finished: { rows: [0, 1, 2], color: 'text-accent' },
  running: { rows: [1, 2], color: 'text-purple-vivid' },
  needs: { rows: [0, 2], color: 'text-warning' },
  remaining: { rows: [0, 1, 2], color: 'text-primary' },
};
export type ProgressKind = keyof typeof patterns;
export const progressKinds = Object.keys(patterns) as ProgressKind[];

export function segmentDots(kind: ProgressKind, start: number, end: number) {
  const { rows } = patterns[kind];
  const dots: Dot[] = [];
  for (let x = start; x < end; x++) for (const row of rows) dots.push([x, row]);
  return dots;
}

export function ProgressPath({ kind, dots }: { kind: ProgressKind; dots: Dot[] }) {
  const { color } = patterns[kind];
  return (
    <path
      data-group={kind}
      className={cn(color, 'forced-colors:text-inherit')}
      d={dotPath(dots)}
      strokeOpacity={kind === 'remaining' ? UNLIT : 1}
    />
  );
}
