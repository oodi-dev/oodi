import type { ReactNode } from 'react';
import { dotPath, dotStroke, PITCH, UNLIT } from './dots';
import { PROGRESS_ROWS, progressOff, segmentDots, type Segment } from './progressPatterns';
import { ProgressPlot } from './ProgressPlot';
import { Heading, Text } from './Text';
import { usageSegments } from './usageDots';

const looks = {
  /** What is selected. */
  selected: { className: 'text-accent forced-colors:text-inherit', opacity: 1 },
  /** The rest of its kind. */
  other: { className: progressOff, opacity: 1 },
  /** Everything else. */
  outside: { className: progressOff, opacity: 0.38 },
  free: { className: progressOff, opacity: UNLIT },
};

export interface UsagePart {
  kind: Exclude<keyof typeof looks, 'free'>;
  label: string;
  /** In the unit of `total`. */
  value: number;
}

function Part({ kind, segment }: { kind: keyof typeof looks; segment: Segment }) {
  const { className, opacity } = looks[kind];
  return <path data-group={kind} className={className} d={dotPath(segmentDots(segment))} strokeOpacity={opacity} />;
}

/** What there is of something, split by who uses it. The rest is unlit. Dots that change turn over. */
export function UsageBar({
  title,
  used,
  of,
  total,
  parts,
  format,
  tip,
  aside,
  note,
}: {
  title: string;
  /** Beside the title: what is in use, and `of` how much. */
  used: string;
  of: string;
  total: number;
  parts: UsagePart[];
  format: (value: number) => string;
  /** An `InfoTip` after the title's line. */
  tip?: ReactNode;
  /** At the end of the title's line. */
  aside?: ReactNode;
  /** At the end of the legend, where it can come and go without moving the bar. */
  note?: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <Heading level={3}>{title}</Heading>
        <Text mono tabular>
          {used}
        </Text>
        <Text color="secondary" className="whitespace-nowrap">
          of {of}
        </Text>
        {tip}
        {aside && <span className="ms-auto">{aside}</span>}
      </div>
      <ProgressPlot rows={PROGRESS_ROWS} segmented off={progressOff}>
        {(cols) => {
          const { parts: placed, free } = usageSegments(
            parts.map(({ value }) => value),
            total,
            cols,
          );
          return (
            <>
              {parts.map(({ kind }, i) => placed[i] && <Part key={kind} kind={kind} segment={placed[i]} />)}
              {free && <Part kind="free" segment={free} />}
            </>
          );
        }}
      </ProgressPlot>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {parts.map(({ kind, label, value }) => (
          <li key={kind} className="flex min-w-0 items-center gap-1.5">
            <svg aria-hidden width={3 * PITCH} height={PROGRESS_ROWS * PITCH} {...dotStroke} className="shrink-0">
              <Part kind={kind} segment={[0, 3]} />
            </svg>
            <Text variant="supporting" lines={1} className="max-w-40">
              {label}
            </Text>
            <Text variant="supporting" mono tabular color="primary">
              {format(value)}
            </Text>
          </li>
        ))}
        {note && <li className="ms-auto">{note}</li>}
      </ul>
    </section>
  );
}
