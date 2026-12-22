import type { LucideIcon } from 'lucide-react';
import { Cpu, HardDrive, MemoryStick, Network } from 'lucide-react';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { ReactNode } from 'react';
import { useSysStats } from '../hooks/useSysStats';
import type { ChromePalette } from '../lib/chrome-colors';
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
import { LoadingText } from './LoadingText';

interface Props {
  c: ChromePalette;
  /** The rail: each stat's icon over a small meter. */
  collapsed: boolean;
  /** One row of readings in a short sidebar. */
  compact?: boolean;
  tooltips: boolean;
}

// base03 (fgMuted) is a comment color and too faint for live values.
const VALUE_COLOR = 'var(--color-text-secondary)';
/** The plots' one ink, readable on the nav in any palette. */
const INK = 'var(--color-text-primary)';
const HALF = 0.35;
const UNLIT = 0.13;
const DOT_RADIUS = 1.23;

function fmtBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)}G`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(0)}M`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(0)}K`;
  return `${bytes}B`;
}

function fmtPct(used: number, total: number): string {
  if (!total) return '0%';
  return `${Math.round((used / total) * 100)}%`;
}

/** The stat icons' size, which the Tailscale row's glyph matches. */
export const ICON_SIZE = 13;

/** Said in place of a reading that stopped updating. */
const STALE = CONNECTION_STATE_LABEL.reconnecting;
/** Shown in its place. */
const NO_VALUE = '–';

/** A plot on the dot grid, a level dimmer once its values are stale. */
function DotPlot({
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
      style={{ display: 'block', flexShrink: 0, color: INK }}
    >
      {levels.map(([level, opacity]) => (
        <path key={level} data-level={level} d={dotPath(dots[level])} strokeOpacity={opacity} />
      ))}
    </svg>
  );
}

function StatIcon({ icon: StatIconType, c }: { icon: LucideIcon; c: ChromePalette }) {
  return (
    <span aria-hidden style={{ display: 'flex', color: c.fgMuted, flexShrink: 0 }}>
      <StatIconType size={ICON_SIZE} />
    </span>
  );
}

/** A stat's reading, at the nav's end. */
function Value({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden style={{ color: VALUE_COLOR, flex: 1, textAlign: 'end', whiteSpace: 'pre' }}>
      {children}
    </span>
  );
}

/** One stat: a row beside the icon, or on the rail, a small meter under it. */
function Stat({ collapsed, children }: { collapsed: boolean; children: ReactNode }) {
  return (
    <div
      style={
        collapsed
          ? { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px', paddingBlock: '2px' }
          : { display: 'flex', alignItems: 'center', gap: '8px', minHeight: `${ROWS * PITCH}px` }
      }
    >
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
  live: boolean;
}

function UsageMeter({ icon, label, used, total, detail, live, c, collapsed, compact, tooltips }: UsageMeterProps) {
  const fraction = total ? Math.min(1, used / total) : 0;
  const percent = fmtPct(used, total);
  const text = live ? `${percent}, ${detail}` : STALE;
  return (
    <Tooltip isEnabled={tooltips} content={`${label}: ${text}`} placement="end">
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuetext={text}
      >
        <Stat collapsed={collapsed}>
          <StatIcon icon={icon} c={c} />
          {collapsed ? (
            <DotPlot name="meter" dots={railDots([fraction], 0.5)} cols={RAIL_COLS} rows={1} live={live} />
          ) : (
            <>
              {!compact && <DotPlot name="meter" dots={meterDots(fraction)} cols={COLS} rows={ROWS} live={live} />}
              <Value>{live ? percent : NO_VALUE}</Value>
            </>
          )}
        </Stat>
      </div>
    </Tooltip>
  );
}

/** The server's CPU, memory, disk, and network, in the side nav above its footer icons. */
export function SysStatBar({ c, collapsed, compact, tooltips }: Props) {
  const { stats, state, live, network } = useSysStats();
  // The frame then shows its own spinner or dialog.
  const { reconnecting } = useControlReconnect();

  if (!stats) {
    return (
      <div role="status" data-sys-stats style={{ color: c.fgDim, textAlign: collapsed ? 'center' : undefined }}>
        {state === 'connected' || reconnecting ? (
          '—'
        ) : (
          <LoadingText isStatus={false} isCompact={collapsed}>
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
    <div
      data-sys-stats
      className="btm-mono"
      style={{
        display: 'flex',
        ...(compact
          ? { flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' }
          : { flexDirection: 'column' }),
        gap: '6px',
        fontSize: '12px',
        lineHeight: '15px',
      }}
    >
      <Tooltip isEnabled={tooltips} content={cpuDetail} placement="end">
        <div role="img" aria-label={cpuDetail}>
          <Stat collapsed={collapsed}>
            <StatIcon icon={Cpu} c={c} />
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
        used={stats.mem_used}
        total={stats.mem_total}
        detail={`${fmtBytes(stats.mem_used)} of ${fmtBytes(stats.mem_total)} used`}
        live={live}
        c={c}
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
          detail={`${fmtBytes(stats.disk.available)} free of ${fmtBytes(stats.disk.total)}`}
          live={live}
          c={c}
          compact={compact}
          collapsed={collapsed}
        />
      )}
      <Tooltip isEnabled={tooltips} content={netDetail} placement="end">
        <div role="img" aria-label={netDetail}>
          <Stat collapsed={collapsed}>
            <StatIcon icon={Network} c={c} />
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
                <span style={{ display: 'flex', flexDirection: 'column', flex: 1, gap: '3px' }}>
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
