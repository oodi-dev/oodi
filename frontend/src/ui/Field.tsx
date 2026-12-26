// Adapted from shadcn/ui's field, input, and textarea; see third-party/shadcn-ui/NOTICE.
import { Field as Base } from '@base-ui/react/field';
import { cva, type VariantProps } from 'class-variance-authority';
import { Check, CircleAlert, X } from 'lucide-react';
import {
  useRef,
  type ChangeEvent,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { BaseButton, IconButton } from './Button';
import { cn } from './cn';
import { InfoTip } from './InfoTip';

/** The box of a text field or selector. */
export const control = cva(
  'flex w-full min-w-0 items-center gap-1.5 rounded-md border border-border-strong bg-surface text-primary ' +
    "has-aria-invalid:border-error aria-invalid:border-error [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      size: {
        sm: 'min-h-control-sm px-1.5',
        md: 'min-h-control-md px-2',
        lg: 'min-h-control-lg px-2.5',
      },
      disabled: { true: 'opacity-50', false: 'not-aria-disabled:hover:veil-hover' },
    },
    defaultVariants: { size: 'md', disabled: false },
  },
);

/** Around an input. A press beside the text reaches it. */
// `relative`, over what a tip at the label takes for a finger.
const box = 'relative focus-ring-field cursor-text pointer-coarse:min-h-11';
const focusInput = (event: MouseEvent<HTMLElement>) => {
  if (event.target instanceof Element && event.target.closest('input, textarea, button')) return;
  event.preventDefault();
  event.currentTarget.querySelector<HTMLElement>(':scope > input, :scope > textarea')?.focus();
};

const input =
  'min-w-0 flex-1 self-stretch bg-transparent outline-none placeholder:text-secondary ' +
  // `clearable` is ours.
  '[&::-webkit-search-cancel-button]:hidden';

export interface FieldProps {
  /** Always there for screen readers, also with `hideLabel`. */
  label: string;
  /** Where a heading or the row already says it. */
  hideLabel?: boolean;
  /** Longer than a description: opens from a button at the label. */
  tip?: ReactNode;
  /** Below the control. */
  description?: ReactNode;
  /** What is wrong with the value, instead of the description. */
  error?: string | null;
  /** What to know about a value that is valid, or about the choices. */
  warning?: string | null;
  required?: boolean;
  /** Says so at the label. */
  optional?: boolean;
  /** For layout, such as a width. */
  className?: string;
}

/**
 * A label, a control, and what to say about it. The control is one that takes Base UI's field,
 * as those in `src/ui/` do, or with `group` several, which name
 * themselves. `messageId` is for these too: the id of what is said below, which their element refers to.
 * `reason` is why it is disabled, for screen readers, as a tooltip shows it.
 */
export function Field({
  label,
  hideLabel = false,
  tip,
  description,
  error,
  warning,
  required = false,
  optional = false,
  group = false,
  messageId,
  reason,
  hideError = false,
  className,
  children,
}: FieldProps & {
  group?: boolean;
  messageId?: string;
  reason?: string;
  hideError?: boolean;
  children: ReactNode;
}) {
  const name = cn('type-label text-primary', hideLabel && 'sr-only');
  return (
    // `relative`, else a hidden label makes what is around a scroll area scroll.
    <Base.Root data-field invalid={!!error} className={cn('relative flex min-w-0 flex-col gap-1', className)}>
      <div className={cn('flex items-center gap-1', hideLabel && !tip && 'sr-only')}>
        {group ? (
          <span aria-hidden className={name}>
            {label}
          </span>
        ) : (
          <Base.Label className={name}>{label}</Base.Label>
        )}
        {required && !hideLabel && (
          <span aria-hidden className="type-label text-secondary">
            *
          </span>
        )}
        {optional && !hideLabel && <span className="type-supporting text-secondary">Optional</span>}
        {tip != null && (
          <InfoTip atField label={`About ${label}`}>
            {tip}
          </InfoTip>
        )}
      </div>
      {children}
      <div id={messageId} className="contents">
        {/* Not the tooltip's `aria-description`, which a message below would replace. */}
        {reason && <Base.Description className="sr-only">{reason}</Base.Description>}
        {error ? (
          <Base.Error match className={hideError ? 'sr-only' : 'type-supporting text-error'}>
            {error}
          </Base.Error>
        ) : (
          <>
            {warning && <Base.Description className="type-supporting text-warning">{warning}</Base.Description>}
            {description != null && (
              <Base.Description className="type-supporting text-secondary">{description}</Base.Description>
            )}
          </>
        )}
      </div>
    </Base.Root>
  );
}

type Native<T extends 'input' | 'textarea'> = Omit<
  ComponentProps<T>,
  'value' | 'defaultValue' | 'onChange' | 'size' | 'className' | 'style' | 'children' | 'autoFocus'
>;

interface TextProps extends FieldProps, Pick<VariantProps<typeof control>, 'size'> {
  value: string;
  onChange: (value: string) => void;
  /** Paths, names, and code. */
  mono?: boolean;
  /** Focuses it when it appears, or when its dialog opens. */
  autoFocus?: boolean;
}

/** The field's own props, and those for the element. */
export function splitField<P extends FieldProps>({
  label,
  hideLabel,
  tip,
  description,
  error,
  warning,
  required,
  optional,
  className,
  ...rest
}: P) {
  return { field: { label, hideLabel, tip, description, error, warning, required, optional, className }, rest };
}

export interface TextInputProps extends TextProps, Native<'input'> {
  /** Before the text. May be a separately labeled control, such as a color swatch. */
  icon?: ReactNode;
  /** Shows a button that empties it. */
  clearable?: boolean;
  /** The value passed a check. */
  success?: boolean;
  /** The error is behind an icon in the field, for a toolbar whose height stays. */
  errorInside?: boolean;
}

/** One line of text. Native attributes and events, such as `autoComplete` and `onKeyDown`, go to the input. */
export function TextInput(props: TextInputProps) {
  const { field, rest } = splitField(props);
  const {
    value,
    onChange,
    size,
    mono,
    icon,
    success,
    errorInside = false,
    clearable,
    autoFocus,
    disabled = false,
    ref,
    ...native
  } = rest;
  const element = useRef<HTMLInputElement>(null);
  return (
    <Field {...field} hideError={errorInside}>
      <span className={cn(control({ size, disabled }), box)} onMouseDown={focusInput}>
        {icon && <span className="flex shrink-0 text-secondary">{icon}</span>}
        <Base.Control
          // Otherwise the field's generated labelledby wins over an explicit name.
          {...(native['aria-label'] && { 'aria-labelledby': undefined })}
          {...native}
          ref={(node: HTMLInputElement | null) => {
            element.current = node;
            assign(ref, node);
          }}
          value={value}
          onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
          required={field.required}
          disabled={disabled}
          autoFocus={autoFocus}
          data-autofocus={autoFocus || undefined}
          className={cn(input, mono ? 'type-code' : 'type-body')}
        />
        {success && !field.error && <Check role="img" aria-label="Valid" className="shrink-0 text-success" />}
        {errorInside && field.error && (
          <BaseButton
            variant="inherit"
            size="xs"
            square
            aria-label={field.error}
            tooltip={field.error}
            tooltipProps={{ onPress: true }}
            className="-me-0.5 text-error"
            // The focus stays in the field.
            onMouseDown={(event) => event.preventDefault()}
          >
            <CircleAlert className="size-4" />
          </BaseButton>
        )}
        {clearable && value && !disabled && !native.readOnly && (
          <IconButton
            size="sm"
            icon={<X />}
            label={`Clear ${field.label}`}
            tooltip="Clear"
            className="-my-1 -me-1.5 phone:-me-2.5 phone:min-w-11"
            onClick={() => {
              onChange('');
              element.current?.focus();
            }}
          />
        )}
      </span>
    </Field>
  );
}

export type TextAreaProps = Omit<TextProps, 'onChange'> &
  Native<'textarea'> &
  ({ readOnly: true; onChange?: TextProps['onChange'] } | { onChange: TextProps['onChange'] }) & {
    /** Its height in lines, or the least with `grow`. */
    rows?: number;
    /** Grows with its text, up to the height that `className` or its container leaves. */
    grow?: boolean;
    /** Fills the available height, with room for an optional action inside. */
    fill?: boolean;
    action?: ReactNode;
  };

export function TextArea(props: TextAreaProps) {
  const { field, rest } = splitField(props);
  const {
    value,
    onChange,
    size,
    mono,
    autoFocus,
    rows = 3,
    fill,
    action,
    grow = false,
    disabled = false,
    ref,
    ...native
  } = rest;
  return (
    <Field {...field}>
      <span className={cn(control({ size, disabled }), box, 'px-0', fill && 'flex-1')} onMouseDown={focusInput}>
        <Base.Control
          render={<textarea rows={rows} {...native} ref={ref} style={{ '--rows': rows } as CSSProperties} />}
          value={value}
          onChange={(event) => onChange?.(event.target.value)}
          required={field.required}
          disabled={disabled}
          autoFocus={autoFocus}
          data-autofocus={autoFocus || undefined}
          className={cn(
            input,
            'resize-y px-2 py-1.5',
            fill && 'min-h-0 resize-none',
            action && 'pe-12',
            mono ? 'type-code' : 'type-body',
            grow && 'field-sizing-content min-h-[calc(var(--rows)*1lh+--spacing(3))] resize-none',
          )}
        />
        {action && <span className="absolute top-2 end-2">{action}</span>}
      </span>
    </Field>
  );
}

function assign<T>(ref: Ref<T> | undefined, node: T | null) {
  if (typeof ref === 'function') ref(node);
  else if (ref) ref.current = node;
}
