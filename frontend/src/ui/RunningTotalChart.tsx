import { useLayoutEffect, useRef, useState } from 'react';
import { Heading, Text } from './Text';

const timeLabel = (seconds: number) =>
  new Date(seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

type Stroke = 'total' | 'dashed' | 'dotted' | 'blue' | 'green' | 'purple' | 'cyan' | 'orange';

function lineStyle(stroke: Stroke) {
  if (stroke === 'total') return { stroke: 'var(--color-text-primary)' };
  if (stroke === 'dashed' || stroke === 'dotted')
    return { stroke: 'var(--color-text-secondary)', strokeDasharray: stroke === 'dashed' ? '6 4' : '1 4' };
  return { stroke: `var(--color-data-categorical-${stroke})` };
}

export interface ChartLine {
  label: string;
  /** Unique within a chart, even when two agents use the same model name. */
  stroke: Stroke;
  values: number[];
}

export function LineKey({ stroke }: { stroke: Stroke }) {
  return (
    <svg width="14" height="12" aria-hidden="true" className="shrink-0">
      <line x1="1" x2="13" y1="6" y2="6" {...lineStyle(stroke)} strokeWidth={2} strokeLinecap="round" />
    </svg>
  );
}

// The chart's proportions, drawn at its width in pixels so its labels keep their size.
const CHART_WIDTH = 720;
const CHART_HEIGHT = 210;
/** Below this the labels would leave too little of a narrow chart. */
const MIN_CHART_HEIGHT = 160;
/** Room for a time label and the gap to the next. */
const TIME_LABEL_WIDTH = 72;

/** Cumulative values at two or more equally spaced Unix timestamps in seconds. */
export function RunningTotalChart({
  title,
  timestamps,
  lines,
  format,
  minimum = 1,
  formatAxis = format,
  ...props
}: {
  title: string;
  timestamps: number[];
  lines: ChartLine[];
  format: (value: number) => string;
  minimum?: number;
  formatAxis?: (value: number, max: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(CHART_WIDTH);
  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    // A hidden chart has no width.
    const measure = () => setWidth((was) => svg.clientWidth || was);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const height = Math.max(MIN_CHART_HEIGHT, (width * CHART_HEIGHT) / CHART_WIDTH);
  const last = timestamps.length - 1;
  const max = Math.max(minimum, ...lines.map((line) => line.values[last]));
  const left = 54,
    right = width - 28,
    top = 14,
    bottom = height - 34;
  const x = (i: number) => left + (i / Math.max(1, last)) * (right - left);
  const y = (value: number) => bottom - (value / max) * (bottom - top);
  const times = last < 2 || right - left < 2 * TIME_LABEL_WIDTH ? [0, last] : [0, Math.floor(last / 2), last];
  const index = hover === null ? last : Math.min(hover, last);
  return (
    <div {...props} className="flex flex-col gap-3 min-w-0">
      <Heading level={3}>{title}</Heading>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${title}, running total`}
        tabIndex={0}
        className="w-full scroll-my-1 rounded-md text-secondary focus-ring"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setHover(Math.max(0, Math.min(last, index + (event.key === 'ArrowLeft' ? -1 : 1))));
        }}
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const position = ((event.clientX - rect.left) / rect.width) * width;
          setHover(Math.max(0, Math.min(last, Math.round(((position - left) / (right - left)) * last))));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <title>{title}</title>
        <desc>
          Running totals over the selected range.{' '}
          {lines.map((line) => `${line.label}: ${format(line.values[last])}`).join('. ')}.
        </desc>
        {[0, 0.5, 1].map((fraction) => (
          <g key={fraction}>
            <line x1={left} x2={right} y1={y(max * fraction)} y2={y(max * fraction)} stroke="var(--color-border)" />
            <text x={left - 8} y={y(max * fraction) + 4} textAnchor="end" fill="currentColor" fontSize={11}>
              {formatAxis(max * fraction, max)}
            </text>
          </g>
        ))}
        {lines.map((line) => (
          <polyline
            key={line.stroke}
            data-line={line.label}
            points={line.values.map((value, i) => `${x(i)},${y(value)}`).join(' ')}
            fill="none"
            {...lineStyle(line.stroke)}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {hover !== null && (
          <line x1={x(index)} x2={x(index)} y1={top} y2={bottom} stroke="var(--color-text-secondary)" />
        )}
        {times.map((i) => (
          <text key={i} x={x(i)} y={height - 10} textAnchor="middle" fill="currentColor" fontSize={11}>
            {timeLabel(timestamps[i])}
          </text>
        ))}
      </svg>
      <div className="flex gap-3 items-center flex-wrap">
        <Text variant="supporting">{timeLabel(timestamps[index])}</Text>
        {lines.length === 0 && <Text variant="supporting">None in this range</Text>}
        {lines.map((line) => (
          <div key={line.stroke} className="flex gap-1 items-center min-w-0">
            <LineKey stroke={line.stroke} />
            <Text variant="supporting" color="primary" mono>
              {format(line.values[index])}
            </Text>
            <Text variant="supporting" mono className="wrap-anywhere">
              {line.label}
            </Text>
          </div>
        ))}
      </div>
    </div>
  );
}
