import { HistoryPlot } from '../HistoryPlot';
import { Text } from '../Text';

const percent = (value: number) => `${Math.round(value)}%`;
const wave = Array.from({ length: 60 }, (_, i) => 40 + 25 * Math.sin(i / 5));

export default function HistoryPlots() {
  return (
    <div className="grid gap-5">
      {(
        [
          ['A minute', wave],
          ['Just started', wave.slice(0, 12)],
          ['Readings missing', wave.map((value, i) => (i > 25 && i < 35 ? null : value))],
          ['Below the floor', wave.map(() => 1)],
          ['None yet', []],
        ] as [string, (number | null)[]][]
      ).map(([name, values]) => (
        <div key={name} className="grid gap-1">
          <Text variant="supporting">{name}</Text>
          <HistoryPlot label={name} period="Last minute" values={values} cols={60} floor={10} format={percent} />
        </div>
      ))}
    </div>
  );
}
