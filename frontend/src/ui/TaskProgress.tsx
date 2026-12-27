import { ProgressPlot } from './dotPaths';
import { patterns, ProgressPath, segmentDots, type ProgressKind } from './progressPatterns';
import { cn } from './cn';

export interface ProgressStep {
  label: string;
  kind: ProgressKind;
}

export function stepCount(steps: ProgressStep[]) {
  const done = steps.filter(({ kind }) => kind === 'finished').length;
  return `${done} of ${steps.length} ${steps.length === 1 ? 'step' : 'steps'} done`;
}

export function TaskProgress({ steps }: { steps: ProgressStep[] }) {
  if (!steps.length) return null;
  const summary = steps.map(({ label, kind }) => `${label} ${kind === 'needs' ? 'needs you' : kind}`).join(', ');
  return (
    <div role="img" aria-label={`Task progress · ${summary}`} className="min-w-0">
      <ProgressPlot rows={3} segments={steps.length}>
        {(cols) => {
          const stride = (cols + 1) / steps.length;
          return steps.map(({ kind }, i) => (
            <ProgressPath key={i} kind={kind} dots={segmentDots(kind, i * stride, (i + 1) * stride - 1)} />
          ));
        }}
      </ProgressPlot>
      <div aria-hidden className="flex">
        {steps.map(({ label, kind }, i) => (
          <div key={i} className="@container min-w-0 flex-1">
            <span
              className={cn(
                'mt-2 hidden type-supporting text-center wrap-anywhere @min-[4rem]:block',
                kind === 'remaining' ? 'text-secondary' : patterns[kind].color,
              )}
            >
              {label}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
