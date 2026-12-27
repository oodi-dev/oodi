import { StatusIcon } from '../StatusIcon';
import { Text } from '../Text';

const STEPS = [
  ['pending', 'Waiting for permission'],
  ['running', 'Running tests'],
  ['done', 'Build complete'],
  ['error', 'Lint failed'],
] as const;

export default function StatusIcons() {
  return (
    <div className="flex flex-col gap-2">
      {STEPS.map(([status, text]) => (
        <div key={status} className="flex items-center gap-2">
          <StatusIcon status={status} label={status} />
          <Text>{text}</Text>
        </div>
      ))}
    </div>
  );
}
