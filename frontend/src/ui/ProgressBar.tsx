// Adapted from shadcn/ui's progress. See third-party/shadcn-ui/NOTICE.
import { Progress as Base } from '@base-ui/react/progress';
import { cva, type VariantProps } from 'class-variance-authority';
import { roundedPercent } from '../lib/progress';
import { cn } from './cn';
import { progressDots } from './dots';
import { dotPaths } from './dotPaths';
import { ProgressPlot } from './ProgressPlot';

const indicator = cva('', {
  variants: {
    variant: { accent: 'text-accent', success: 'text-success', warning: 'text-warning', error: 'text-error' },
  },
  defaultVariants: { variant: 'accent' },
});

export interface ProgressBarProps extends VariantProps<typeof indicator> {
  label: string;
  /** Where the surrounding text already gives the label and value. */
  hideLabel?: boolean;
  /** Percent complete. */
  value: number;
  formatValue?: (value: number) => string;
  /** Use when the spoken reading needs more detail than the label. */
  'aria-valuetext'?: string;
  className?: string;
}

export function ProgressBar({
  label,
  hideLabel,
  value,
  formatValue,
  variant,
  className,
  'aria-valuetext': valueText,
}: ProgressBarProps) {
  const percent = Math.max(0, Math.min(100, value));
  const text = formatValue?.(percent) ?? roundedPercent(percent, 2);
  return (
    <Base.Root
      value={percent}
      aria-valuetext={valueText ?? text}
      className={cn('flex min-w-0 flex-col gap-1', className)}
    >
      <div
        className={cn(
          'flex flex-wrap items-baseline justify-between gap-x-2 type-label text-primary',
          hideLabel && 'sr-only',
        )}
      >
        <Base.Label className="wrap-anywhere">{label}</Base.Label>
        <span aria-hidden className="wrap-anywhere tabular-nums">
          {text}
        </span>
      </div>
      <Base.Track className={indicator({ variant })}>
        <ProgressPlot rows={2}>{(cols) => dotPaths(progressDots(percent / 100, cols))}</ProgressPlot>
      </Base.Track>
    </Base.Root>
  );
}
