import { cpuDots, NETWORK_ROWS, networkDots } from '../../lib/sysStats';
import { COLS, ROWS } from '../dots';
import { PROGRESS_ROWS, segmentDots } from '../progressPatterns';
import { StatPlot } from '../StatPlot';
import { Text } from '../Text';

const cores = cpuDots([0, 12, 42, 91, 32, 84, 5, 65]);
const samples = Array.from({ length: COLS }, (_, i) =>
  i > 20 && i < 26 ? null : { tx: i % 14 < 5 ? 0 : 10 ** (4 + Math.sin(i)), rx: 10 ** (5 + 2 * Math.sin(i / 4)) },
);

export default function StatPlots() {
  return (
    <div className="flex flex-wrap gap-8">
      <StatPlot title="Cores" value="max 91%" detail="Load of eight cores" dots={cores} rows={ROWS} live />
      <StatPlot title="Stale" value="max –" detail="Load of eight cores: stale" dots={cores} rows={ROWS} live={false} />
      <StatPlot
        title="Network"
        value="↑  8K ↓  3M"
        detail="Network upload and download rates"
        tip="Sent above the middle row and received below it"
        dots={networkDots(samples)}
        rows={NETWORK_ROWS}
        live
      />
      <StatPlot
        title="Disk"
        value="81%"
        detail="Disk, 81% used"
        dots={{ lit: segmentDots([0, 43]), half: [], unlit: segmentDots([43, COLS]) }}
        rows={PROGRESS_ROWS}
        live
      >
        <Text variant="supporting">189G free of 994G</Text>
      </StatPlot>
    </div>
  );
}
