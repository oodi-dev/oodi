import type { ReactNode } from 'react';
import { COLS, PITCH, type Dots } from './dots';
import { DotPlot } from './DotPlot';
import { Heading, Text } from './Text';
import { Tooltip } from './Tooltip';

/** One of a machine's readings, as a small plot below its title and value. */
export function StatPlot({
  title,
  value,
  detail,
  tip,
  dots,
  rows,
  live,
  children,
}: {
  title: string;
  /** Short, beside the title. */
  value: string;
  /** The reading in full, for screen readers and on hover. */
  detail: string;
  /** How to read the plot, on hover. */
  tip?: string;
  dots: Dots;
  rows: number;
  /** False once the reading is stale. The plot keeps it, a level dimmer. */
  live: boolean;
  /** Below the plot. */
  children?: ReactNode;
}) {
  return (
    <Tooltip
      isLabel
      onPress
      content={
        <>
          {detail}
          {tip && <span className="block">{tip}</span>}
        </>
      }
    >
      <section aria-label={title} className="flex w-min shrink-0 flex-col gap-2" style={{ minWidth: COLS * PITCH }}>
        {/* Text grows with the browser's font size, the plot doesn't. */}
        <div className="flex flex-wrap items-baseline justify-between gap-x-1">
          <Heading level={3}>{title}</Heading>
          <Text variant="supporting" mono color="primary" className="whitespace-pre">
            {value}
          </Text>
        </div>
        <div role="img" aria-label={detail} className="text-accent forced-colors:text-inherit">
          <DotPlot name={title.toLowerCase()} dots={dots} cols={COLS} rows={rows} live={live} />
        </div>
        {children}
      </section>
    </Tooltip>
  );
}
