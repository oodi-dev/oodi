import { StatusIcon } from '../StatusIcon';
import { Text } from '../Text';

const STEPS = [
  ['done', 'Read the guide'],
  ['running', 'Run the tests'],
  ['pending', 'Push, once you allow it'],
  ['error', 'Open the browser'],
] as const;

export default function StatusIcons() {
  return (
    <>
      <div className="flex flex-col gap-2">
        {STEPS.map(([status, text]) => (
          <div key={status} className="flex items-center gap-2">
            <StatusIcon status={status} label={status} />
            <Text>{text}</Text>
          </div>
        ))}
      </div>
    </>
  );
}
