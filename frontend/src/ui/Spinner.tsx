import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './cn';

const spinner = cva('inline-block shrink-0', {
  variants: {
    size: { sm: 'size-3.5', md: 'size-5', lg: 'size-9' },
    color: { accent: 'text-accent', inherit: '' },
  },
  defaultVariants: { size: 'md', color: 'accent' },
});

interface SpinnerProps extends VariantProps<typeof spinner> {
  /** What is loading. Without it, the text beside the spinner has to say so. */
  label?: string;
  className?: string;
}

/** For loading, fetching, and submitting only. Ongoing work is a still `StateDot`. */
export function Spinner({ label, size, color, className }: SpinnerProps) {
  return (
    <span
      role={label ? 'progressbar' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-spinner
      className={cn(spinner({ size, color }), className)}
    >
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        className="size-full animate-turn"
      >
        <circle cx="8" cy="8" r="6.5" strokeOpacity="0.25" />
        <circle cx="8" cy="8" r="6.5" pathLength="8" strokeDasharray="3 5" strokeLinecap="round" />
      </svg>
    </span>
  );
}
