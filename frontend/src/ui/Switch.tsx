// Adapted from shadcn/ui's switch. See third-party/shadcn-ui/NOTICE.
import { Switch as Base } from '@base-ui/react/switch';
import { useId, type ReactNode } from 'react';
import { cn } from './cn';
import { InfoTip } from './InfoTip';
import { Spinner } from './Spinner';

export interface SwitchProps {
  label: string;
  hideLabel?: boolean;
  tip?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  loading?: boolean;
  className?: string;
}

/** A setting that takes effect immediately. Use Checkbox for a choice applied on submit. */
export function Switch({
  label,
  hideLabel,
  tip,
  checked,
  onChange,
  disabled,
  loading,
  className,
  ...props
}: SwitchProps) {
  const id = useId();
  const inactive = disabled || loading;
  return (
    <div className={cn('relative flex min-h-control-sm min-w-0 items-center gap-1 pointer-coarse:min-h-11', className)}>
      <label
        htmlFor={id}
        className={cn(
          'min-w-0 type-label wrap-anywhere text-primary select-none',
          hideLabel && 'sr-only',
          disabled && 'opacity-50',
          !inactive && 'cursor-pointer',
        )}
      >
        {label}
      </label>
      {tip != null && <InfoTip label={`About ${label}`}>{tip}</InfoTip>}
      <Base.Root
        {...props}
        nativeButton
        render={<button type="button" />}
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        readOnly={inactive}
        aria-disabled={inactive || undefined}
        aria-busy={loading || undefined}
        className={cn(
          // The margin has its wider area.
          'touch-target touch-target-wide phone:me-1 relative ms-auto inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-border-strong bg-surface px-0.5 text-secondary focus-ring',
          'aria-checked:justify-end aria-checked:border-transparent aria-checked:bg-accent-bg aria-checked:text-on-accent',
          disabled && 'opacity-50',
          !inactive && 'cursor-pointer hover:veil-hover active:veil-pressed',
        )}
      >
        <Base.Thumb className="pointer-events-none flex size-3.5 rounded-full bg-current forced-colors:bg-[ButtonText]">
          {loading && (
            <Spinner
              size="sm"
              color="inherit"
              // 1px wider than the thumb on each side, to go around the corner dots.
              className="-m-px size-4 rounded-full bg-surface text-secondary forced-colors:bg-[ButtonFace] forced-colors:text-[ButtonText]"
            />
          )}
        </Base.Thumb>
      </Base.Root>
    </div>
  );
}
