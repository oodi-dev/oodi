import type { ComponentType } from 'react';
import { CornerSign, type Alert } from './Badge';
import { Text } from './Text';
import { dotPaths } from './dotPaths';
import { COLS, dotStroke, meterDots, PITCH, RAIL_COLS, railDots, ROWS, type Dots } from './dots';

/** A plot on the dot grid, a level dimmer once its values are stale. */
export function DotPlot({
  dots,
  cols,
  rows,
  live = true,
  name,
}: {
  dots: Dots;
  cols: number;
  rows: number;
  live?: boolean;
  name: string;
}) {
  return (
    <svg
      aria-hidden
      data-dot-plot={name}
      width={cols * PITCH}
      height={rows * PITCH}
      {...dotStroke}
      className="block shrink-0"
    >
      {dotPaths(dots, live)}
    </svg>
  );
}

/** What the meters beside or below it are of. An alert colors it and puts a sign on its corner. */
export function MeterIcon({ icon: Icon, alert }: { icon: ComponentType<{ className?: string }>; alert?: Alert }) {
  return (
    <Text variant="inherit" color={alert ?? 'secondary'} aria-hidden className="relative flex shrink-0">
      <Icon className="size-3.5" />
      {alert && <CornerSign alert={alert} />}
    </Text>
  );
}

/**
 * A fraction from 0 to 1 drawn as a two-dot bar or a single row on the rail.
 * The surrounding link or meter supplies the accessible name and reading.
 */
export function MeterPlot({ name, fraction, collapsed }: { name: string; fraction: number; collapsed?: boolean }) {
  return collapsed ? (
    <DotPlot name={name} dots={railDots(fraction)} cols={RAIL_COLS} rows={1} />
  ) : (
    <DotPlot name={name} dots={meterDots(fraction)} cols={COLS} rows={ROWS} />
  );
}
