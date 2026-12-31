import { useSysStats } from '../../hooks/useSysStats';
import { CONNECTION_STATE_LABEL } from '../../lib/connectionState';
import { formatBytes } from '../../lib/processFormat';
import { cpuDots, fmtShort, NETWORK_ROWS, networkDots } from '../../lib/sysStats';
import { COLS, ROWS } from '../../ui/dots';
import { PROGRESS_ROWS, segmentDots } from '../../ui/progressPatterns';
import { StatPlot } from '../../ui/StatPlot';
import { Text } from '../../ui/Text';

/** In place of a reading that is missing or stale. */
const NO_VALUE = '–';
const percent = (value: number) => `${Math.round(value)}%`;

export function SwapInUse() {
  const { stats, live } = useSysStats();
  return (
    <Text variant="supporting" className="whitespace-nowrap">
      Swap{' '}
      <Text variant="inherit" mono tabular>
        {live && stats ? formatBytes(stats.swap_used) : NO_VALUE}
      </Text>
    </Text>
  );
}

/** What the machine does that no pane accounts for: each core, the network and the disk. */
export function MachinePlots() {
  const { stats, state, live, network } = useSysStats();
  const missing = CONNECTION_STATE_LABEL[state === 'reconnecting' ? 'reconnecting' : 'connecting'];
  const cpu = stats?.cpu ?? [];
  const busiest = percent(Math.max(0, ...cpu));
  const average = percent(cpu.reduce((a, b) => a + b, 0) / Math.max(1, cpu.length));
  const [sent, received] = [stats?.net_tx ?? 0, stats?.net_rx ?? 0].map(fmtShort);
  const disk = stats?.disk;
  const used = disk ? (disk.total - disk.available) / Math.max(1, disk.total) : 0;
  const filled = Math.round(used * COLS);
  const space = disk && `${fmtShort(disk.available)} free of ${fmtShort(disk.total)}`;
  // Padded, so the arrows stay in place.
  const rates = [sent, received].map((rate) => (live ? rate : NO_VALUE).padStart(4));
  return (
    <div className="flex shrink-0 flex-wrap gap-x-8 gap-y-4">
      <StatPlot
        title="Cores"
        value={`max ${live ? busiest : NO_VALUE}`}
        detail={`Load of each core: ${
          !live ? missing : cpu.length === 1 ? average : `${average} average across ${cpu.length}, busiest ${busiest}`
        }`}
        dots={cpuDots(cpu)}
        rows={ROWS}
        live={live}
      />
      <StatPlot
        title="Network"
        value={`↑${rates[0]} ↓${rates[1]}`}
        detail={`Network: ${live ? `↑ ${sent}/s sent, ↓ ${received}/s received` : missing}`}
        tip="The last minute, sent above the middle row and received below it"
        dots={networkDots(network)}
        rows={NETWORK_ROWS}
        live={live}
      />
      <StatPlot
        title="Disk"
        value={live && disk ? percent(used * 100) : NO_VALUE}
        detail={`Server home volume: ${!live ? missing : space ? `${percent(used * 100)} used, ${space}` : 'unknown'}`}
        dots={{ lit: segmentDots([0, filled]), half: [], unlit: segmentDots([filled, COLS]) }}
        rows={PROGRESS_ROWS}
        live={live}
      >
        <Text variant="supporting">{live ? (space ?? 'Unknown') : NO_VALUE}</Text>
      </StatPlot>
    </div>
  );
}
