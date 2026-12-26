import { NumberField as Base } from '@base-ui/react/number-field';
import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { cn } from './cn';
import { control, Field, type FieldProps } from './Field';
import { isComposing } from './keys';

export interface NumberInputProps extends FieldProps {
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  /** Report typed values on Enter or blur. */
  deferTyping?: boolean;
  disabled?: boolean;
}

const button =
  'grid w-control-md shrink-0 place-items-center rounded-sm focus-ring-inset enabled:cursor-pointer enabled:hover:veil-hover enabled:active:veil-pressed disabled:opacity-50 pointer-coarse:w-11';

/** Direct entry and stepping. Clearing the input gives null. */
export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  integer,
  deferTyping,
  disabled,
  ...field
}: NumberInputProps) {
  const [draft, setDraft] = useState<number | null>();
  const commit = (next: number | null) => {
    setDraft(undefined);
    if (next !== value) onChange(next);
  };
  return (
    <Field {...field}>
      <Base.Root
        value={draft === undefined ? value : draft}
        onValueChange={deferTyping ? setDraft : onChange}
        onValueCommitted={deferTyping ? commit : undefined}
        min={min}
        max={max}
        step={step}
        smallStep={step}
        largeStep={step * 10}
        format={{ useGrouping: false, maximumFractionDigits: integer ? 0 : 20 }}
        required={field.required}
        disabled={disabled}
      >
        <Base.Group
          className={cn(
            control({ disabled }),
            'relative items-stretch gap-0 px-0 focus-ring-field pointer-coarse:min-h-11',
          )}
        >
          <Base.Decrement className={button} aria-label={`Decrease ${field.label}`}>
            <Minus aria-hidden />
          </Base.Decrement>
          <Base.Input
            className="min-w-0 flex-1 bg-transparent text-center type-body tabular-nums outline-none"
            // An incomplete number can blur without a commit.
            onBlur={() => setDraft(undefined)}
            onKeyDown={(event) => {
              if (!deferTyping || event.key !== 'Enter' || isComposing(event.nativeEvent)) return;
              event.preventDefault();
              // Use the same parsing, bounds and formatting as a Tab out of the field.
              event.currentTarget.blur();
              event.currentTarget.focus({ preventScroll: true });
            }}
          />
          <Base.Increment className={button} aria-label={`Increase ${field.label}`}>
            <Plus aria-hidden />
          </Base.Increment>
        </Base.Group>
      </Base.Root>
    </Field>
  );
}
