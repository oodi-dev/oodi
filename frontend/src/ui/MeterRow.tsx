import { OctagonAlert, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { CornerSign } from './Badge';
import { cn } from './cn';
import { Text } from './Text';
import { COLS, dotPath, dotStroke, meterDots, PITCH, RAIL_COLS, railDots, ROWS, type Dots } from './dots';

const HALF = 0.35;
const UNLIT = 0.13;

/** Group dots by brightness so even a long plot needs only three paths. */
export function dotPaths(dots: Dots, live = true) {
  const levels = [
    ['unlit', UNLIT],
    ['half', live ? HALF : UNLIT],
    ['lit', live ? 1 : HALF],
  ] as const;
  return levels.map(([level, opacity]) => (
    <path key={level} data-level={level} d={dotPath(dots[level])} strokeOpacity={opacity} />
  ));
}

/** A plot on the dot grid, a level dimmer once its values are stale. */
export function DotPlot({
  dots,
  cols,
  rows,
  live,
  name,
}: {
  dots: Dots;
  cols: number;
  rows: number;
  live: boolean;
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

type Alert = 'warning' | 'error';

function Sign({ alert, corner }: { alert: Alert; corner?: boolean }) {
  const Icon = alert === 'warning' ? TriangleAlert : OctagonAlert;
  return corner ? (
    <CornerSign>
      <Icon className="size-2.5" />
    </CornerSign>
  ) : (
    <Icon className="absolute end-full me-1.25 top-1/2 -translate-y-1/2 size-3" />
  );
}

/** Colors the icon for an alert and optionally places the sign in its corner. */
export function MeterIcon({
  icon: Icon,
  alert,
  corner,
}: {
  icon: ComponentType<{ className?: string }>;
  alert?: Alert;
  corner?: boolean;
}) {
  return (
    <Text variant="inherit" color={alert ?? 'secondary'} aria-hidden className="relative flex shrink-0">
      <Icon className="size-3.5" />
      {alert && corner && <Sign alert={alert} corner />}
    </Text>
  );
}

/** An end-aligned reading with an alert sign unless the compact row puts it on the icon. */
export function MeterValue({ children, alert, compact }: { children: ReactNode; alert?: Alert; compact?: boolean }) {
  return (
    <Text variant="compact" color={alert ?? 'secondary'} mono aria-hidden className="flex-1 text-end whitespace-pre">
      {alert && !compact ? (
        <span className="relative">
          <Sign alert={alert} />
          {children}
        </span>
      ) : (
        children
      )}
    </Text>
  );
}

/** The surrounding meter, image or link supplies the accessible name and reading. */
export function MeterRow({
  icon,
  collapsed,
  compact,
  alert,
  children,
  value,
}: {
  /** Omit for stacked readings that share an icon and size each row to its contents. */
  icon?: LucideIcon;
  /** Stack the plot below the icon and hide the value. Takes precedence over compact. */
  collapsed?: boolean;
  /** Show only the icon and value side by side. */
  compact?: boolean;
  alert?: Alert;
  /** The expanded or rail plot, hidden in compact rows. */
  children: ReactNode;
  /** Strings use MeterValue with the row's alert. Other nodes supply their own styling and sign. */
  value: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-center',
        collapsed ? 'flex-col gap-0.75 py-0.5' : 'gap-2',
        icon && !collapsed && 'min-h-5.25',
      )}
    >
      {icon && <MeterIcon icon={icon} alert={alert} corner={collapsed || compact} />}
      {(collapsed || !compact) && children}
      {!collapsed &&
        (typeof value === 'string' ? (
          <MeterValue alert={alert} compact={compact}>
            {value}
          </MeterValue>
        ) : (
          value
        ))}
    </div>
  );
}

/** A fraction from 0 to 1 drawn as a two-dot bar or a single row on the rail. */
export function MeterPlot({
  name,
  fraction,
  collapsed,
  live,
}: {
  name: string;
  fraction: number;
  collapsed?: boolean;
  live: boolean;
}) {
  return collapsed ? (
    <DotPlot name={name} dots={railDots([fraction], 0.5)} cols={RAIL_COLS} rows={1} live={live} />
  ) : (
    <DotPlot name={name} dots={meterDots(fraction)} cols={COLS} rows={ROWS} live={live} />
  );
}
