import type { LucideIcon } from 'lucide-react';
import { Cpu, HardDrive, MemoryStick, Network, OctagonAlert, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatBytes } from '../lib/processFormat';
import { CornerSign } from '../ui/Badge';
import { useSysStats, type SysStats } from '../hooks/useSysStats';
import { CONNECTION_STATE_LABEL } from '../lib/connectionState';
import { useControlReconnect } from '../hooks/useControlReconnect';
import {
  COLS,
  cpuDots,
  dotPath,
  fmtRate,
  meterDots,
  NETWORK_ROWS,
  networkDots,
  networkScale,
  PITCH,
  RAIL_COLS,
  railDots,
  ROWS,
  type Dots,
} from '../lib/sysStats';
import { cn } from '../ui/cn';
import { LoadingText } from '../ui/LoadingText';
import { Text } from '../ui/Text';
import { Tooltip } from '../ui/Tooltip';

interface Props {
  /** The rail: each stat's icon over a small meter. */
  collapsed: boolean;
  /** One row of readings in a short sidebar. */
  compact?: boolean;
  tooltips: boolean;
}

const HALF = 0.35;
const UNLIT = 0.13;
const DOT_RADIUS = 1.23;

function fmtDiskBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)}G`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(0)}M`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(0)}K`;
  return `${bytes}B`;
}

function fmtPct(used: number, total: number): string {
  if (!total) return '0%';
  return `${Math.round((used / total) * 100)}%`;
}

/** Said in place of a reading that stopped updating. */
const STALE = CONNECTION_STATE_LABEL.reconnecting;
/** Shown in its place. */
const NO_VALUE = '–';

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
  const levels = [
    ['unlit', UNLIT],
    ['half', live ? HALF : UNLIT],
    ['lit', live ? 1 : HALF],
  ] as const;
  return (
    <svg
      aria-hidden
      data-dot-plot={name}
      width={cols * PITCH}
      height={rows * PITCH}
      fill="none"
      stroke="currentColor"
      strokeWidth={2 * DOT_RADIUS}
      strokeLinecap="round"
      className="block shrink-0"
    >
      {levels.map(([level, opacity]) => (
        <path key={level} data-level={level} d={dotPath(dots[level])} strokeOpacity={opacity} />
      ))}
    </svg>
  );
}

type Alert = 'warning' | 'error';

export function Sign({ alert, corner }: { alert: Alert; corner?: boolean }) {
  const Icon = alert === 'warning' ? TriangleAlert : OctagonAlert;
  return corner ? (
    <CornerSign>
      <Icon className="size-2.5" />
    </CornerSign>
  ) : (
    <Icon className="absolute end-full me-1.25 top-1/2 -translate-y-1/2 size-3" />
  );
}

/** A stat's reading, at the nav's end. */
function Value({ children, alert, compact }: { children: ReactNode; alert?: Alert; compact?: boolean }) {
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

/** One stat: a row beside the icon, or on the rail, a small meter under it. */
function Stat({
  icon: Icon,
  collapsed,
  children,
  alert,
  compact,
}: {
  icon: LucideIcon;
  alert?: Alert;
  compact?: boolean;
  collapsed: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn('flex items-center', collapsed ? 'flex-col gap-0.75 py-0.5' : 'min-h-5.25 gap-2')}>
      <Text variant="inherit" color={alert ?? 'secondary'} aria-hidden className="relative flex shrink-0">
        <Icon className="size-3.5" />
        {alert && (collapsed || compact) && <Sign alert={alert} corner />}
      </Text>
      {children}
    </div>
  );
}

interface UsageMeterProps extends Props {
  icon: LucideIcon;
  label: string;
  used: number;
  total: number;
  /** Spoken and shown on hover, e.g. "3.1G of 16.0G used". */
  detail: string;
  pressure?: SysStats['pressure'];
  swap?: number;
  live: boolean;
}

function UsageMeter({
  icon,
  label,
  used,
  total,
  detail,
  pressure,
  swap,
  live,
  collapsed,
  compact,
  tooltips,
}: UsageMeterProps) {
  const fraction = total ? Math.min(1, used / total) : 0;
  const percent = fmtPct(used, total);
  const alert = !live ? undefined : pressure === 'critical' ? 'error' : pressure === 'warning' ? 'warning' : undefined;
  const reading = live ? `${percent}, ${detail}` : STALE;
  const level = live && pressure ? `Pressure: ${pressure}` : undefined;
  const swapText = live && swap != null ? `Swap: ${formatBytes(swap)}` : undefined;
  const text = [reading, level, swapText].filter(Boolean).join(', ');
  const tip = (
    <span>
      {label}: {reading}
      {level && (
        <Text variant="inherit" color={alert ?? 'inherit'} className="block">
          {level}
        </Text>
      )}
      {swapText && <span className="block">{swapText}</span>}
    </span>
  );
  return (
    <Tooltip content={tooltips && tip} isLabel onPress side="right">
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuetext={text}
      >
        <Stat icon={icon} collapsed={collapsed} compact={compact} alert={alert}>
          {collapsed ? (
            <DotPlot name="meter" dots={railDots([fraction], 0.5)} cols={RAIL_COLS} rows={1} live={live} />
          ) : (
            <>
              {!compact && <DotPlot name="meter" dots={meterDots(fraction)} cols={COLS} rows={ROWS} live={live} />}
              <Value alert={alert} compact={compact}>
                {live ? percent : NO_VALUE}
              </Value>
            </>
          )}
        </Stat>
      </div>
    </Tooltip>
  );
}

/** The server's CPU, memory, disk, and network, in the side nav above its footer icons. */
export function SysStatBar({ collapsed, compact, tooltips }: Props) {
  const { stats, state, live, network } = useSysStats();
  // The frame then shows its own spinner or dialog.
  const { reconnecting } = useControlReconnect();

  if (!stats) {
    return (
      <div role="status" data-sys-stats>
        {state === 'connected' || reconnecting ? (
          <Text variant="supporting">—</Text>
        ) : (
          <LoadingText announce={false} compact={collapsed}>
            {CONNECTION_STATE_LABEL[state]}
          </LoadingText>
        )}
      </div>
    );
  }

  const cpuMean = stats.cpu.reduce((a, b) => a + b, 0) / Math.max(1, stats.cpu.length);
  const cpuAverage = Math.round(cpuMean);
  const cpuBusiest = Math.round(Math.max(0, ...stats.cpu));
  const cpuText =
    stats.cpu.length === 1
      ? `${cpuAverage}%`
      : `${cpuAverage}% average across ${stats.cpu.length} cores, busiest ${cpuBusiest}%`;
  const cpuDetail = `CPU: ${live ? cpuText : STALE}`;
  const down = fmtRate(stats.net_rx);
  const up = fmtRate(stats.net_tx);
  const netDetail = `Network: ${live ? `↓ ${down}/s received, ↑ ${up}/s sent` : STALE}`;

  return (
    <div data-sys-stats className={cn('flex gap-1.5', compact ? 'flex-wrap items-center justify-between' : 'flex-col')}>
      <Tooltip content={tooltips && cpuDetail} isLabel onPress side="right">
        <div role="img" aria-label={cpuDetail}>
          <Stat icon={Cpu} collapsed={collapsed}>
            {collapsed ? (
              <DotPlot name="cpu" dots={railDots([cpuMean / 100], 0.5)} cols={RAIL_COLS} rows={1} live={live} />
            ) : (
              <>
                {!compact && <DotPlot name="cpu" dots={cpuDots(stats.cpu)} cols={COLS} rows={ROWS} live={live} />}
                <Value>{live ? `${cpuAverage}%` : NO_VALUE}</Value>
              </>
            )}
          </Stat>
        </div>
      </Tooltip>
      <UsageMeter
        tooltips={tooltips}
        icon={MemoryStick}
        label="Memory"
        pressure={stats.pressure}
        swap={stats.swap_used}
        used={stats.mem_used}
        total={stats.mem_total}
        detail={`${formatBytes(stats.mem_used)} of ${formatBytes(stats.mem_total)} used`}
        live={live}
        compact={compact}
        collapsed={collapsed}
      />
      {stats.disk && (
        <UsageMeter
          tooltips={tooltips}
          icon={HardDrive}
          label="Server home volume"
          used={stats.disk.total - stats.disk.available}
          total={stats.disk.total}
          detail={`${fmtDiskBytes(stats.disk.available)} free of ${fmtDiskBytes(stats.disk.total)}`}
          live={live}
          compact={compact}
          collapsed={collapsed}
        />
      )}
      <Tooltip content={tooltips && netDetail} isLabel onPress side="right">
        <div role="img" aria-label={netDetail}>
          <Stat icon={Network} collapsed={collapsed}>
            {collapsed ? (
              <DotPlot
                name="network"
                dots={railDots([networkScale(stats.net_tx), networkScale(stats.net_rx)])}
                cols={RAIL_COLS}
                rows={3}
                live={live}
              />
            ) : (
              <>
                {!compact && (
                  <DotPlot name="network" dots={networkDots(network)} cols={COLS} rows={NETWORK_ROWS} live={live} />
                )}
                {/* Each line centered on its half; padded, so the arrows stay still. */}
                <span className="flex flex-1 flex-col gap-0.75">
                  <Value>↑ {(live ? up : NO_VALUE).padStart(4)}</Value>
                  <Value>↓ {(live ? down : NO_VALUE).padStart(4)}</Value>
                </span>
              </>
            )}
          </Stat>
        </div>
      </Tooltip>
    </div>
  );
}
