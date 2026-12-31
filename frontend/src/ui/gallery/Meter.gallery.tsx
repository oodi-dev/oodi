import { Bot } from 'lucide-react';
import { MeterIcon, MeterPlot } from '../Meter';
import { Text } from '../Text';

const samples = [
  { percent: 0, state: 'Empty' },
  { percent: 42, state: 'Normal' },
  { percent: 78, state: 'Warning', alert: 'warning' },
  { percent: 100, state: 'Error', alert: 'error' },
] as const;

export default function Meters() {
  return (
    <div className="grid max-w-72 gap-5">
      {['Expanded', 'Collapsed (rail)'].map((layout) => {
        const collapsed = layout === 'Collapsed (rail)';
        return (
          <div key={layout} className="grid gap-2">
            <Text weight="semibold">{layout}</Text>
            <div className={collapsed ? 'flex flex-wrap gap-4' : 'grid gap-2'}>
              {samples.map((sample) => (
                <div key={sample.state} className="grid gap-1">
                  <Text variant="supporting">{sample.state}</Text>
                  <div
                    role="meter"
                    aria-label={`${layout} · ${sample.state}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={sample.percent}
                    className={collapsed ? 'flex flex-col items-center gap-0.75 py-0.5' : 'flex items-center gap-2'}
                  >
                    <MeterIcon icon={Bot} alert={'alert' in sample ? sample.alert : undefined} />
                    <MeterPlot name="meter" fraction={sample.percent / 100} collapsed={collapsed} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
