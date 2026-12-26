// Adapted from shadcn/ui's progress. See third-party/shadcn-ui/NOTICE.
import { Progress as Base } from '@base-ui/react/progress';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './cn';

const indicator = cva('h-full bg-current forced-colors:forced-color-adjust-none', {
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
  className?: string;
}

export function ProgressBar({ label, hideLabel, value, formatValue, variant, className }: ProgressBarProps) {
  const percent = Math.max(0, Math.min(100, value));
  const text = formatValue?.(percent) ?? `${Math.round(percent)}%`;
  return (
    <Base.Root value={percent} aria-valuetext={text} className={cn('flex min-w-0 flex-col gap-1', className)}>
      <div className={cn('flex items-baseline justify-between gap-2 type-label text-primary', hideLabel && 'sr-only')}>
        <Base.Label className="wrap-anywhere">{label}</Base.Label>
        <span className="shrink-0 tabular-nums">{text}</span>
      </div>
      <Base.Track className="h-1.5 overflow-hidden rounded-full bg-muted outline -outline-offset-1 outline-border-strong">
        <Base.Indicator className={indicator({ variant })} />
      </Base.Track>
    </Base.Root>
  );
}
