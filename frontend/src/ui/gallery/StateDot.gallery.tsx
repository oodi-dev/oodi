import { StateDot, type DotShape } from '../StateDot';
import { Heading, Text } from '../Text';

const STATES: [DotShape, string][] = [
  ['pending', 'Draft or queued'],
  ['working', 'Working'],
  ['ready', 'Ready to merge or accept'],
  ['done', 'Done or idle'],
  ['info', 'Information'],
  ['success', 'Success'],
  ['attention', 'Needs you'],
  ['error', 'Failed'],
];

export default function StateDots() {
  return (
    <>
      {[false, true].map((selected) => (
        <div
          key={String(selected)}
          className={`flex flex-col gap-2 self-start rounded-md p-3 ${selected ? 'bg-accent-muted on-selected' : 'bg-surface'}`}
        >
          {STATES.map(([shape, text]) => (
            <div key={shape} className="flex items-center gap-2">
              <StateDot shape={shape} />
              <Text>{text}</Text>
            </div>
          ))}
        </div>
      ))}
      <Heading level={3}>Alone, it names the state</Heading>
      <div className="flex items-center gap-3">
        <StateDot shape="attention" label="Agent blocked" />
        <StateDot shape="error" label="Task failed" />
        <StateDot shape="info" label="Update available" />
        <StateDot shape="success" label="Success" />
      </div>
    </>
  );
}
