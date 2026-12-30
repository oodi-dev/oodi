import { memo, useLayoutEffect, useState, type ReactNode, type Ref } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { dotPath, dotStroke, PITCH, UNLIT, type Dot } from './dots';
import { timelineLayout } from './timelineLayout';
import { Text } from './Text';
import { Tooltip } from './Tooltip';

const patterns = {
  plan: ['text-(color:--color-data-categorical-purple)', [0, 1, 2]],
  implement: ['text-(color:--color-data-categorical-blue)', [0, 1, 2, 3, 4]],
  review: ['text-(color:--color-data-categorical-orange)', [0, 2, 4]],
  fix: ['text-(color:--color-data-categorical-green)', [0, 1, 3, 4]],
  setup: ['text-secondary', [2]],
  ci: ['text-(color:--color-data-categorical-cyan)', [0, 4]],
  merge: ['text-secondary', [0, 1, 4]],
  blocked: ['text-secondary', [1, 3]],
  waiting: ['text-primary', [0, 1]],
} as const;
type TimelineRole = keyof typeof patterns | 'research' | 'revise';

export interface TimelineMark {
  at: number;
  label: string;
  day?: boolean;
  align?: 'start' | 'center' | 'end';
}

export interface TimelineItem {
  role: TimelineRole;
  /** Fractions of the axis width. */
  start: number;
  end: number;
  label: string;
  description: string;
  details?: ReactNode;
  faded?: boolean;
  overlay?: boolean;
  before?: boolean;
  after?: boolean;
  step?: number;
  onClick?: () => void;
}

/** Measure once at the axis for all tracks. */
export function useTimelineWidth(initial: number) {
  const [el, ref] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(initial);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWidth(Math.round(w));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [ref, width] as const;
}

export function TimelineAxis({ marks, ref }: { marks: TimelineMark[]; ref?: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className="relative h-5 w-full" aria-hidden data-timeline-axis>
      {marks.map((tick, i) => (
        <Text
          key={i}
          variant="supporting"
          tabular
          data-timeline-tick
          className={`absolute top-0 whitespace-nowrap ${tick.align === 'start' ? '' : tick.align === 'end' ? '-translate-x-full' : '-translate-x-1/2'}`}
          style={{ left: `${tick.at * 100}%` }}
        >
          {tick.label}
        </Text>
      ))}
    </div>
  );
}

export function TimelineHeader({ children }: { children?: ReactNode }) {
  return (
    <div className="sticky top-0 z-10 self-stretch bg-[var(--btm-frame,var(--color-background-surface))]">
      {children}
    </div>
  );
}

const Plot = memo(function Plot({ role, cols, faded }: { role: TimelineRole; cols: number; faded?: boolean }) {
  const pattern = role === 'research' ? 'implement' : role === 'revise' ? 'fix' : role;
  const [color, rows] = patterns[pattern];
  // A wait has only its own two rows, in a band above the steps.
  const count = pattern === 'waiting' ? 2 : 5;
  const lit: Dot[] = [];
  const unlit: Dot[] = [];
  for (let x = 0; x < cols; x++)
    for (let y = 0; y < count; y++) ((rows as readonly number[]).includes(y) ? lit : unlit).push([x, y]);
  const height = count * PITCH;
  return (
    <svg
      aria-hidden
      className={`pointer-events-none block forced-colors:text-inherit ${color}`}
      width="100%"
      height={height}
      viewBox={`0 0 ${cols * PITCH} ${height}`}
      preserveAspectRatio="none"
      {...dotStroke}
    >
      {unlit.length > 0 && (
        <path
          data-level="unlit"
          className="text-primary forced-colors:text-inherit"
          d={dotPath(unlit)}
          strokeOpacity={UNLIT}
        />
      )}
      <path data-level="lit" d={dotPath(lit)} strokeOpacity={faded ? 0.55 : 1} />
    </svg>
  );
});

type Sample = Pick<TimelineItem, 'role' | 'label' | 'faded'>;

export function TimelineLegend({ items, children }: { items: Sample[]; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-timeline-legend>
      {items.map(({ label, role, faded }) => (
        <span key={label} className="flex items-center gap-1">
          <span className="w-6 shrink-0">
            <Plot role={role} cols={8} faded={faded} />
          </span>
          <Text variant="supporting">{label}</Text>
        </span>
      ))}
      {children}
    </div>
  );
}

function Bar({
  item,
  left,
  right,
  before,
  after,
  cols,
  top,
  height,
}: {
  item: TimelineItem;
  left: number;
  right: number;
  before: number;
  after: number;
  cols: number;
  top: number;
  height: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip content={open ? (item.details ?? item.description) : item.description} onOpenChange={setOpen}>
      <button
        type="button"
        aria-label={item.label}
        onClick={item.onClick}
        className="focus-ring absolute flex cursor-pointer items-center overflow-clip hover:bg-overlay-hover focus-visible:z-1 focus-visible:outline-offset-0"
        data-timeline-segment={item.role}
        data-timeline-step={item.step}
        data-faded={item.faded || undefined}
        data-overlay={item.overlay || undefined}
        data-continues-before={item.before || undefined}
        data-continues-after={item.after || undefined}
        style={{ left: `${(left / cols) * 100}%`, width: `${((right - left) / cols) * 100}%`, top, height }}
      >
        {item.before && (
          <ChevronLeft
            data-timeline-continues="before"
            aria-hidden
            className="pointer-events-none absolute left-0 size-2.5 -translate-x-1/4 stroke-3 text-primary"
          />
        )}
        <span
          style={{
            marginLeft: `${(100 * before) / (right - left)}%`,
            width: `${(100 * (right - left - before - after)) / (right - left)}%`,
          }}
        >
          <Plot role={item.role} cols={right - left - before - after} faded={item.faded} />
        </span>
        {item.after && (
          <ChevronRight
            data-timeline-continues="after"
            aria-hidden
            className="pointer-events-none absolute right-0 size-2.5 translate-x-1/4 stroke-3 text-primary"
          />
        )}
      </button>
    </Tooltip>
  );
}

export function TimelineTrack({
  label,
  id,
  width,
  items,
  gridlines = [],
  breaks = [],
}: {
  label: string;
  id?: number;
  width: number;
  items: TimelineItem[];
  gridlines?: TimelineMark[];
  breaks?: { at: number; width: number }[];
}) {
  const cols = Math.max(1, Math.round(width / PITCH));
  const work = timelineLayout(
    items.filter((item) => !item.overlay),
    cols,
  );
  const waits = timelineLayout(
    items.filter((item) => item.overlay),
    cols,
  );
  const height = 8 * PITCH;
  const offset = waits.lanes * height;
  return (
    <div
      className="relative w-full"
      style={{ height: offset + work.lanes * height }}
      role="group"
      aria-label={label}
      data-timeline-track={id ?? ''}
    >
      {breaks.map(({ at, width }, i) => (
        <span
          key={i}
          aria-hidden
          data-timeline-break
          className="pointer-events-none absolute inset-y-0 border-x border-dashed border-secondary bg-overlay-hover"
          style={{ left: `${(at - width / 2) * 100}%`, width: `${width * 100}%` }}
        />
      ))}
      {gridlines.map(({ at, day }, i) => (
        <span
          key={i}
          aria-hidden
          className={`pointer-events-none absolute inset-y-0 border-s ${day ? 'border-border-strong' : 'border-border'}`}
          style={{ left: `min(100% - var(--border-width), ${at * 100}%)` }}
        />
      ))}
      {work.bars.map((bar, i) => (
        <Bar key={i} {...bar} cols={cols} top={offset + bar.lane * height} height={height} />
      ))}
      {waits.bars.map((bar, i) => (
        <Bar key={i} {...bar} cols={cols} top={bar.lane * height} height={height} />
      ))}
    </div>
  );
}
