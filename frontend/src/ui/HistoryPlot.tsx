import { dotPaths } from './dotPaths';
import { dotStroke, PITCH } from './dots';
import { Tooltip } from './Tooltip';
import { historyDots, HISTORY_ROWS } from './usageDots';

/** Recent readings as a line of dots over a dimmer area. */
export function HistoryPlot({
  label,
  period,
  values,
  cols,
  floor,
  format,
}: {
  /** What it plots, for screen readers. */
  label: string;
  /** The time all columns cover, as in `Last minute`. */
  period: string;
  /** Oldest first, null where a reading is missing. */
  values: (number | null)[];
  cols: number;
  /** Readings below it stay low, rather than fill the plot. */
  floor: number;
  format: (value: number) => string;
}) {
  const known = values.slice(-cols).filter((value) => value !== null);
  const range = known.length
    ? `${period}: ${format(Math.min(...known))} to ${format(Math.max(...known))}`
    : `${period}: no readings yet`;
  return (
    <Tooltip content={range}>
      <svg
        role="img"
        aria-label={`${label}. ${range}`}
        viewBox={`0 0 ${cols * PITCH} ${HISTORY_ROWS * PITCH}`}
        width={cols * PITCH}
        {...dotStroke}
        className="block max-w-full text-accent forced-colors:text-inherit"
      >
        {dotPaths(historyDots(values, cols, floor))}
      </svg>
    </Tooltip>
  );
}
