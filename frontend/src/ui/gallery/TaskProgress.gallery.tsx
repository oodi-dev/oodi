import { TaskProgress, stepCount, type ProgressStep } from '../TaskProgress';
import { Text } from '../Text';

function Example({ status, steps }: { status: string; steps: ProgressStep[] }) {
  return (
    <div className="grid min-w-0 gap-2">
      <Text variant="supporting">
        {status}
        {steps.length > 0 && ` · ${stepCount(steps)}`}
      </Text>
      <TaskProgress steps={steps} />
    </div>
  );
}

export default function Progress() {
  const review: ProgressStep[] = [
    { label: 'Plan', kind: 'finished' },
    { label: 'Review plan', kind: 'finished' },
    { label: 'Implement', kind: 'finished' },
    { label: 'Review 1', kind: 'running' },
    { label: 'Checks', kind: 'remaining' },
    { label: 'Merge', kind: 'remaining' },
  ];
  return (
    <div className="grid max-w-3xl gap-5">
      <Example status="Canceled before starting" steps={[]} />
      <Example status="Not started" steps={review.slice(2).map(({ label }) => ({ label, kind: 'remaining' }))} />
      <Example status="Review 1: working" steps={review} />
      <Example
        status="Reviews 1 and 2: working"
        steps={[
          { label: 'Implement', kind: 'finished' },
          { label: 'Review 1', kind: 'running' },
          { label: 'Review 2', kind: 'running' },
          { label: 'Merge', kind: 'remaining' },
        ]}
      />
      <Example
        status="Ready to accept"
        steps={[
          { label: 'Research', kind: 'finished' },
          { label: 'Accept report', kind: 'needs' },
        ]}
      />
      <Example status="Merged" steps={review.map(({ label }) => ({ label, kind: 'finished' }))} />
      <div className="max-w-56">
        <Example
          status="Checks running"
          steps={[
            ...review.slice(0, 4).map(({ label }) => ({ label, kind: 'finished' as const })),
            { label: 'Checks', kind: 'finished' },
            { label: 'Fix checks', kind: 'finished' },
            { label: 'Checks', kind: 'running' },
            { label: 'Merge', kind: 'remaining' },
          ]}
        />
      </div>
    </div>
  );
}
