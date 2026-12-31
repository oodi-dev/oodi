import { animateChevrons, chevronOpacity } from './chevrons';
import { cn } from './cn';
import { dotPath, UNLIT, type Dot } from './dots';

export const PROGRESS_ROWS = 3;

export const progressColors = {
  finished: 'text-accent',
  running: 'text-purple-vivid',
  needs: 'text-warning',
  remaining: 'text-primary',
};
export type ProgressKind = keyof typeof progressColors;
export const progressKinds = Object.keys(progressColors) as ProgressKind[];

const colorOf = (kind: ProgressKind) => cn(progressColors[kind], 'forced-colors:text-inherit');
/** Dots without progress, before the plot lights up too. */
export const progressOff = colorOf('remaining');

/** A segment's first column and the one after its last. */
export type Segment = readonly [start: number, end: number];

export function segmentDots([start, end]: Segment) {
  const dots: Dot[] = [];
  for (let x = start; x < end; x++) for (let y = 0; y < PROGRESS_ROWS; y++) dots.push([x, y]);
  return dots;
}

/** The dots that change together, from left to right. The ends are cut off. */
export function chevronDots([start, end]: Segment) {
  return Array.from({ length: end - start + 1 }, (_, i) => {
    const x = start + i;
    const dots: Dot[] = [];
    if (x < end) dots.push([x, 1]);
    if (i > 0) dots.push([x - 1, 0], [x - 1, 2]);
    return dots;
  });
}

/** Steps the chevrons of each segment while the plot is in view. */
function moveChevrons(group: SVGGElement) {
  const paint = (step: number | null) => {
    for (const { children } of group.children) {
      for (let i = 0; i < children.length; i++) {
        const opacity = String(step === null ? 1 : chevronOpacity(step, i));
        if (children[i].getAttribute('stroke-opacity') !== opacity) children[i].setAttribute('stroke-opacity', opacity);
      }
    }
  };
  let stop: (() => void) | undefined;
  const observer = new IntersectionObserver((entries) => {
    stop?.();
    stop = entries[entries.length - 1].isIntersecting ? animateChevrons(paint) : undefined;
  });
  observer.observe(group.ownerSVGElement!);
  return () => {
    observer.disconnect();
    stop?.();
  };
}

/** Segments of one kind. With `live`, running ones move. */
export function ProgressSegments({
  kind,
  segments,
  live,
}: {
  kind: ProgressKind;
  segments: Segment[];
  live?: boolean;
}) {
  const className = colorOf(kind);
  if (live && kind === 'running') {
    return (
      <g ref={moveChevrons} data-group={kind} data-moving className={className}>
        {segments.map((segment, i) => (
          <g key={i}>
            {chevronDots(segment).map((dots, chevron) => (
              <path key={chevron} d={dotPath(dots)} />
            ))}
          </g>
        ))}
      </g>
    );
  }
  return (
    <path
      data-group={kind}
      className={className}
      d={dotPath(segments.flatMap(segmentDots))}
      strokeOpacity={kind === 'remaining' ? UNLIT : 1}
    />
  );
}
