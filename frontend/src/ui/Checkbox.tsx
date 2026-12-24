// Adapted from shadcn/ui's checkbox; see third-party/shadcn-ui/NOTICE.
import { Check, Minus } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { cn } from './cn';
import { InfoTip } from './InfoTip';
import { Tooltip } from './Tooltip';

export interface CheckboxProps extends Omit<
  ComponentProps<'input'>,
  'type' | 'checked' | 'defaultChecked' | 'value' | 'onChange' | 'size' | 'style' | 'children'
> {
  label: string;
  /** Where the row already says it. */
  hideLabel?: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Some of what it stands for is checked. */
  indeterminate?: boolean;
  /** Longer than a description: opens from a button after the label. */
  tip?: ReactNode;
  description?: ReactNode;
  /** What is wrong, instead of the description. */
  error?: string | null;
  /** Ignores presses, but keeps focus. */
  disabled?: boolean;
  /**
   * At the end of the row, such as a state, or below the label where there is no room.
   * The checkbox then fills its container, and a press anywhere in it counts.
   */
  end?: ReactNode;
  /** Why it is disabled, as its tooltip. */
  disabledReason?: string;
  /** For layout. */
  className?: string;
}

/** A choice that is on or off, the browser's own. Other native attributes go to the input. */
export function Checkbox({
  label,
  hideLabel = false,
  checked,
  onChange,
  indeterminate = false,
  tip,
  description,
  error,
  disabled = false,
  disabledReason,
  end,
  className,
  onClick,
  ...native
}: CheckboxProps) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const inputId = native.id ?? id;
  const labelId = useId();
  const messageId = useId();
  const message = error || description;
  const reason = disabled ? disabledReason : undefined;
  useLayoutEffect(() => {
    // A press resets it.
    input.current!.indeterminate = indeterminate;
  }, [indeterminate, checked]);
  const isRow = end != null;
  const box = (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-0.5',
        isRow ? cn('flex-1 basis-36 py-1', !disabled && 'cursor-pointer') : className,
      )}
    >
      <div className="flex min-w-0 items-center gap-1">
        <Tooltip content={reason} isLabel>
          <label
            className={cn(
              // A row of its own for a finger: with a `touch-target`, one below another would take its presses.
              'inline-flex min-w-0 items-center gap-2 type-label text-primary select-none',
              disabled ? 'opacity-50' : 'cursor-pointer',
              isRow ? 'after:absolute after:inset-0' : 'min-h-control-sm pointer-coarse:min-h-11',
            )}
          >
            <span className="relative flex shrink-0">
              <input
                aria-describedby={message || reason ? messageId : undefined}
                // Not `end`, whose label is only for presses.
                aria-labelledby={isRow ? labelId : undefined}
                {...native}
                id={inputId}
                ref={input}
                type="checkbox"
                checked={checked}
                aria-disabled={disabled || undefined}
                aria-invalid={error ? true : undefined}
                className={cn(
                  'peer relative z-1 focus-ring size-4 appearance-none rounded-sm border border-border-strong bg-surface pointer-coarse:size-5',
                  'checked:border-transparent checked:bg-accent-bg indeterminate:border-transparent indeterminate:bg-accent-bg',
                  'aria-invalid:border-error',
                  disabled ? 'cursor-default' : 'cursor-pointer hover:veil-hover active:veil-pressed',
                )}
                // Not the native `disabled`, which drops the focus. React reports a change also after `preventDefault`.
                onClick={(event) => (disabled ? event.preventDefault() : onClick?.(event))}
                onChange={(event) => !disabled && onChange(event.target.checked)}
              />
              <Check aria-hidden className={cn(mark, 'peer-checked:not-peer-indeterminate:block')} />
              <Minus aria-hidden className={cn(mark, 'peer-indeterminate:block')} />
            </span>
            <span id={labelId} className={cn('min-w-0 wrap-anywhere', hideLabel && 'sr-only')}>
              {label}
            </span>
          </label>
        </Tooltip>
        {tip != null && <InfoTip label={`About ${label}`}>{tip}</InfoTip>}
      </div>
      <div id={messageId} className="contents">
        {/* The tooltip is on the label, and the focus on the input. */}
        {reason && <span className="sr-only">{reason}</span>}
        {message && (
          <div
            className={cn(
              'ps-6 type-supporting wrap-anywhere pointer-coarse:ps-7',
              error ? 'text-error' : 'text-secondary',
            )}
          >
            {message}
          </div>
        )}
      </div>
    </div>
  );
  if (!isRow) return box;
  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-wrap items-center gap-x-2 rounded-md px-2 pointer-coarse:min-h-11',
        !disabled && 'hover:veil-hover active:veil-pressed',
        className,
      )}
    >
      {box}
      {/* Above the label's area, for its tooltip, and a label itself, so that a press on it counts too. */}
      <label
        htmlFor={inputId}
        className={cn(
          'relative ms-auto flex max-w-full min-w-0 items-center gap-1 py-1',
          !disabled && 'cursor-pointer',
        )}
      >
        {end}
      </label>
    </div>
  );
}

const mark = 'pointer-events-none absolute inset-0 z-1 m-auto hidden size-3.5 text-on-accent';
