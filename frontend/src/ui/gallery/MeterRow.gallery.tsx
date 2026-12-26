import { MemoryStick } from 'lucide-react';
import { cpuDots, NETWORK_ROWS, networkDots } from '../../lib/sysStats';
import { COLS, ROWS } from '../dots';
import { DotPlot, MeterPlot, MeterRow } from '../MeterRow';
import { Text } from '../Text';

const samples = [
  { percent: 0, state: 'Empty' },
  { percent: 42, state: 'Normal' },
  { percent: 78, state: 'Warning', alert: 'warning' },
  { percent: 100, state: 'Error', alert: 'error' },
  { percent: 42, state: 'Stale' },
] as const;

const network = Array.from({ length: COLS }, (_, i) => ({
  tx: i % 14 < 5 ? 0 : 10 ** (4 + Math.sin(i)),
  rx: 10 ** (5 + 2 * Math.sin(i / 4)),
}));

export default function MeterRows() {
  return (
    <div className="grid max-w-72 gap-5">
      {['Expanded', 'Compact', 'Collapsed (rail)'].map((layout) => {
        const collapsed = layout === 'Collapsed (rail)';
        const compact = layout === 'Compact';
        return (
          <div key={layout} className="grid gap-2">
            <Text weight="semibold">{layout}</Text>
            <div className={compact || collapsed ? 'flex flex-wrap gap-4' : 'grid gap-2'}>
              {samples.map((sample) => {
                const { percent, state } = sample;
                const live = state !== 'Stale';
                return (
                  <div key={state} className="grid gap-1">
                    <Text variant="supporting">{state}</Text>
                    <div
                      role="meter"
                      aria-label={`${layout} · ${state}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent}
                      aria-valuetext={live ? `${percent}%` : 'Stale'}
                    >
                      <MeterRow
                        icon={MemoryStick}
                        alert={'alert' in sample ? sample.alert : undefined}
                        collapsed={collapsed}
                        compact={compact}
                        value={live ? `${percent}%` : '–'}
                      >
                        <MeterPlot name="meter" fraction={percent / 100} collapsed={collapsed} live={live} />
                      </MeterRow>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      <div className="grid gap-2">
        <Text weight="semibold">CPU</Text>
        <div role="img" aria-label="CPU load across eight cores">
          <DotPlot name="cpu" dots={cpuDots([0, 12, 42, 91, 32, 84, 5, 65])} cols={COLS} rows={ROWS} live />
        </div>
        <Text weight="semibold">Network</Text>
        <div role="img" aria-label="Network upload and download rates">
          <DotPlot name="network" dots={networkDots(network)} cols={COLS} rows={NETWORK_ROWS} live />
        </div>
      </div>
    </div>
  );
}
