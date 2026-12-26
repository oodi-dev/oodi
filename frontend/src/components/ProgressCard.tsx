import type { Progress } from '../lib/progress';
import { Card } from '../ui/Card';
import { ProgressBar } from '../ui/ProgressBar';
import { Spinner } from '../ui/Spinner';
import { StateDot } from '../ui/StateDot';
import { Text } from '../ui/Text';

/** A progress toast: Neovim's progress-messages, native editor language server work. Its container sets the room. */
export function ProgressCard({ progress }: { progress: Progress }) {
  const title = progress.title || progress.source;
  return (
    <Card elevation="md" className="pointer-events-auto flex w-90 max-w-full flex-col gap-1 p-2">
      <div className="flex items-center gap-2">
        {progress.status === 'running' ? (
          // The percentage bar, when shown, carries the name.
          <Spinner size="sm" label={progress.percent === null ? title : undefined} />
        ) : (
          <StateDot
            label={progress.status}
            shape={progress.status === 'success' ? 'success' : progress.status === 'failed' ? 'error' : 'done'}
          />
        )}
        <Text variant="label" lines={1} className="flex-1">
          {title}
        </Text>
        {progress.title && progress.source && <Text variant="supporting">{progress.source}</Text>}
      </div>
      {progress.text && (
        <Text variant="supporting" lines={1}>
          {progress.text}
        </Text>
      )}
      {progress.percent !== null && progress.status === 'running' && (
        <ProgressBar label={title} hideLabel value={progress.percent} />
      )}
    </Card>
  );
}
