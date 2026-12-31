import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { dotPath, dotStroke, PITCH, UNLIT, type Dot } from './dots';
import { onFirstView } from './firstView';
import { isStill } from './motion';
import { PlotTurns } from './plotTurns';

function allDots(cols: number, rows: number) {
  const dots: Dot[] = [];
  for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) dots.push([x, y]);
  return dots;
}

/**
 * Fit whole columns to the track. Even the narrowest epic has room for four groups and three gaps.
 * All dots are off until the plot first comes into view. Then, and at each change, dots turn over.
 */
export function ProgressPlot({
  rows,
  segments = 1,
  segmented = false,
  off = '',
  children,
}: {
  rows: number;
  /** Rounds the width to this many equal ones. */
  segments?: number;
  /** Lights up each segment on its own. */
  segmented?: boolean;
  /** Color of dots that are off, where the plot's own isn't. */
  off?: string;
  children: (cols: number) => ReactNode;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const turns = useRef<PlotTurns>(null);
  const [seen, setSeen] = useState(isStill);
  const [measured, setCols] = useState(7);
  // Equal segments with one column between them, even in a narrow pane.
  const cols = Math.max(2, Math.round((measured + 1) / segments)) * segments - 1;
  useLayoutEffect(() => {
    const element = svg.current!;
    const measure = () => setCols(Math.max(7, Math.min(512, Math.round(element.clientWidth / PITCH))));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const plot = new PlotTurns(svg.current!, canvas.current!, { className: off, opacity: UNLIT });
    turns.current = plot;
    return () => plot.stop();
  }, [off]);
  useLayoutEffect(() => {
    if (seen) return;
    return onFirstView(svg.current!, (order) => {
      turns.current!.light(order, segmented);
      setSeen(true);
    });
  }, [seen, segmented]);
  useLayoutEffect(() => {
    if (seen) turns.current!.update();
  });
  return (
    <div className="relative w-full min-w-0">
      <svg
        ref={svg}
        aria-hidden
        width="100%"
        height={rows * PITCH}
        viewBox={`0 0 ${cols * PITCH} ${rows * PITCH}`}
        preserveAspectRatio="none"
        className="block min-w-0"
        {...dotStroke}
      >
        {!seen && <path data-off className={off} d={dotPath(allDots(cols, rows))} strokeOpacity={UNLIT} />}
        <g data-plot className={seen ? undefined : 'invisible'}>
          {children(cols)}
        </g>
      </svg>
      <canvas
        ref={canvas}
        aria-hidden
        hidden
        className="pointer-events-none absolute inset-0 size-full forced-color-adjust-none"
      />
    </div>
  );
}
