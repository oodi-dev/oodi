import { EpicProgress } from '../EpicProgress';
import { Text } from '../Text';

export default function Progress() {
  return (
    <div className="grid max-w-md gap-4">
      {[
        { total: 0, finished: 0, running: 0, needs: 0 },
        { total: 30, finished: 17, running: 3, needs: 3 },
        { total: 4, finished: 0, running: 4, needs: 0 },
        { total: 1, finished: 0, running: 0, needs: 1 },
        { total: 7, finished: 7, running: 0, needs: 0 },
      ].map((counts) => (
        <div key={counts.total} className="grid gap-1">
          <EpicProgress {...counts} />
          <Text variant="supporting">
            {counts.total
              ? `${counts.finished} of ${counts.total} finished · ${counts.running} running · ${counts.needs} waiting for you`
              : 'No tasks yet'}
          </Text>
        </div>
      ))}
    </div>
  );
}
