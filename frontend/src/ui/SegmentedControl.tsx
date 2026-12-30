import { cva, type VariantProps } from 'class-variance-authority';
import { useId, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { cn } from './cn';
import { Field, splitField, type FieldProps } from './Field';
import { moveFocus } from './roving';
import { Tooltip } from './Tooltip';

const segment = cva(
  'focus-ring touch-target relative inline-flex min-w-0 flex-auto items-center justify-center gap-1.5 rounded-sm type-label ' +
    'text-secondary select-none not-aria-disabled:cursor-pointer not-aria-disabled:not-aria-checked:hover:veil-hover ' +
    'not-aria-disabled:not-aria-checked:active:veil-pressed aria-checked:bg-neutral aria-checked:text-primary ' +
    "forced-colors:aria-checked:outline [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  { variants: { iconOnly: { true: 'pointer-coarse:min-w-11' }, size: { sm: 'px-2', md: 'px-3' } } },
);

const track = cva('flex w-fit max-w-full rounded-md border border-border-strong bg-surface p-px', {
  variants: {
    size: { sm: 'h-control-sm', md: 'h-control-md pointer-coarse:h-11' },
    disabled: { true: 'opacity-50' },
  },
});

interface ControlProps<T extends string>
  extends
    Omit<FieldProps, 'required'>,
    Pick<VariantProps<typeof segment>, 'size'>,
    Omit<ComponentProps<'div'>, keyof FieldProps | 'onChange' | 'children' | 'role'> {
  fill?: boolean;
  value: T | null;
  /** Called for the current value too, which sets a default that was only shown. */
  onChange: (value: T) => void;
  /** Ignores presses, but keeps focus. */
  disabled?: boolean;
  /** Why it is disabled, as its tooltip. */
  disabledReason?: string;
}

type Option<T extends string> = { value: T; label: string };

export type SegmentedControlProps<T extends string> = ControlProps<T> &
  (
    | { iconOnly?: false; options: readonly (Option<T> & { icon?: ReactNode })[] }
    | { iconOnly: true; options: readonly (Option<T> & { icon: ReactElement })[] }
  );

/** One of two to four choices with short labels, all in view. `data-*` and the like go to the control. */
export function SegmentedControl<T extends string>(props: SegmentedControlProps<T>) {
  const { field, rest } = splitField(props);
  const {
    options,
    iconOnly,
    fill,
    value,
    onChange,
    size = 'md',
    disabled = false,
    disabledReason,
    onKeyDown,
    ...native
  } = rest;
  const messageId = useId();
  const reason = disabled ? disabledReason : undefined;
  const said = !!(field.error || field.warning || reason) || field.description != null;
  // With no choice yet, the first is the tab stop.
  const stop = options.some((option) => option.value === value) ? value : options[0]?.value;
  return (
    <Field {...field} group messageId={messageId} reason={reason}>
      <Tooltip content={iconOnly ? undefined : reason} isLabel>
        <div
          aria-describedby={said ? messageId : undefined}
          {...native}
          role="radiogroup"
          aria-label={field.label}
          aria-disabled={disabled || undefined}
          aria-invalid={field.error ? true : undefined}
          className={cn(
            track({ size, disabled }),
            fill && 'w-full phone:@container/segments',
            field.error && 'border-error',
          )}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            // Arrows also choose, as with native radio buttons.
            const next = moveFocus(event, 'radio')?.dataset.value as T | undefined;
            if (next !== undefined && next !== value) onChange(next);
          }}
        >
          {options.map((option) => {
            const button = (
              <button
                key={option.value}
                type="button"
                role="radio"
                data-value={option.value}
                aria-label={iconOnly ? option.label : undefined}
                aria-checked={option.value === value}
                aria-disabled={disabled || undefined}
                tabIndex={option.value === stop ? 0 : -1}
                className={cn(segment({ size, iconOnly }), fill && !iconOnly && '@max-3xs/segments:px-1')}
                onClick={() => !disabled && onChange(option.value)}
              >
                {option.icon}
                {!iconOnly && <span className="truncate">{option.label}</span>}
              </button>
            );
            return iconOnly ? (
              <Tooltip key={option.value} content={reason ? `${option.label} — ${reason}` : option.label} isLabel>
                {button}
              </Tooltip>
            ) : (
              button
            );
          })}
        </div>
      </Tooltip>
    </Field>
  );
}
