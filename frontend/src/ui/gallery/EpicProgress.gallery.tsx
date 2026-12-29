import { EpicProgress, type EpicProgressProps } from '../EpicProgress';
import { Text } from '../Text';

function Example(counts: EpicProgressProps) {
  const { total, finished, running, needs } = counts;
  const remaining = total - finished - running - needs;
  const summary = [
    total ? `${finished.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} finished` : 'No tasks yet',
    running && `${running} running`,
    needs && `${needs} ${needs === 1 ? 'needs' : 'need'} you`,
    remaining && `${remaining} remaining`,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="grid min-w-0 gap-1">
      <EpicProgress {...counts} />
      <Text variant="supporting">{summary}</Text>
    </div>
  );
}

export default function Progress() {
  return (
    <div className="grid max-w-md gap-5">
      <EpicProgress legend total={10} finished={4} running={3} needs={1} />
      <div className="max-w-56">
        <EpicProgress legend total={3} finished={1} running={0} needs={2} />
      </div>
      <Example total={0} finished={0} running={0} needs={0} />
      <Example total={5} finished={0} running={0} needs={0} />
      <Example total={12} finished={7} running={2} needs={1} />
      <Example total={4} finished={0} running={4} needs={0} />
      <Example total={1} finished={0} running={0} needs={1} />
      <Example total={7} finished={7} running={0} needs={0} />
      <Example total={1000000} finished={999997} running={1} needs={1} />
      <div className="max-w-36">
        <Example total={30} finished={17} running={3} needs={3} />
      </div>
      <div className="max-w-36">
        <Example total={60} finished={12} running={40} needs={2} />
      </div>
    </div>
  );
}
