import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { dotStroke, PITCH } from './dots';
import { PlotTurns } from './plotTurns';

/**
 * Fit whole columns to the track. Even the narrowest epic has room for four groups and three gaps.
 * Dots turn over when they change later.
 */
export function ProgressPlot({
  rows,
  segments = 1,
  children,
}: {
  rows: number;
  /** Rounds the width to this many equal ones. */
  segments?: number;
  children: (cols: number) => ReactNode;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const turns = useRef<PlotTurns>(null);
  const [measured, setCols] = useState(7);
  // Equal segments with one column between them, even in a narrow pane.
  const cols = Math.max(2, Math.round((measured + 1) / segments)) * segments - 1;
  useLayoutEffect(() => {
    const element = svg.current!;
    const measure = () => {
      // Hidden with its page, it keeps its columns.
      if (element.clientWidth) setCols(Math.max(7, Math.min(512, Math.round(element.clientWidth / PITCH))));
    };
    measure();
    // Before the paint, as when a page shows again.
    const observer = new ResizeObserver(() => flushSync(measure));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const plot = new PlotTurns(svg.current!, canvas.current!);
    turns.current = plot;
    return () => plot.stop();
  }, []);
  useLayoutEffect(() => turns.current!.update());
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
        <g data-plot>{children(cols)}</g>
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
