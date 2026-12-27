import { Button } from '../Button';
import { createSpinner, Spinner } from '../Spinner';
import { Text } from '../Text';

const Sweep = createSpinner((x, y, mid, phase) => {
  if (Math.abs(x) === mid && Math.abs(y) === mid) return;
  const column = Math.round(-mid * Math.cos(2 * Math.PI * phase));
  const behind = (column - x) * (phase < 0.5 ? 1 : -1);
  return behind === 0 ? 'lit' : behind === 1 ? 'half' : 'unlit';
});

const Wave = createSpinner((x, y, mid, phase) => {
  const height = Math.round(mid * (0.5 + 0.5 * Math.sin(x - 2 * Math.PI * phase)));
  return y === 0 || Math.abs(y) < height ? 'lit' : Math.abs(y) === height ? 'half' : 'unlit';
});

const Bloom = createSpinner((x, y, mid, phase) => {
  const radius = Math.hypot(x, y);
  if (radius > mid + 0.3) return;
  const behind = ((phase + 0.5) % 1) * (mid + 1.5) - radius;
  return radius === 0 || Math.abs(behind) < 0.55 ? 'lit' : behind > 0 && behind < 1.55 ? 'half' : 'unlit';
});

export default function Spinners() {
  return (
    <>
      {Object.entries({ Orbit: Spinner, Sweep, Wave, Bloom }).map(([name, Indicator]) => (
        <div key={name} role="group" aria-label={name} className="flex flex-wrap items-center gap-5">
          <Text weight="semibold" className="w-14">
            {name}
          </Text>
          <Indicator size="sm" label="Reading plan limits" />
          <Indicator label="Checking the server" />
          <Indicator size="lg" label="Connecting to oodi" />
          <Button variant="primary" aria-busy icon={<Indicator size="sm" color="inherit" />}>
            Syncing
          </Button>
        </div>
      ))}
      <div className="flex items-center gap-1.5" role="status">
        <Spinner size="sm" />
        <Text variant="supporting">The text beside it says what is loading</Text>
      </div>
    </>
  );
}
