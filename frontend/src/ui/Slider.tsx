// Adapted from shadcn/ui's slider. See third-party/shadcn-ui/NOTICE.
import { Slider as Base } from '@base-ui/react/slider';
import { Field, type FieldProps } from './Field';

export interface SliderProps extends FieldProps {
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (value: number) => void;
  formatValue?: (value: number) => string;
  disabled?: boolean;
}

/** One bounded value. The thumb reads against the same track on both sides. */
export function Slider({ min, max, step = 1, value, onChange, formatValue = String, disabled, ...field }: SliderProps) {
  const text = formatValue(value);
  return (
    <Field {...field}>
      <Base.Root
        min={min}
        max={max}
        step={step}
        largeStep={10 * step}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        thumbAlignment="edge"
        className="flex min-w-0 items-center gap-2"
      >
        <Base.Control className="relative flex h-control-sm min-w-0 flex-1 touch-none items-center select-none not-data-disabled:cursor-pointer pointer-coarse:h-11">
          <Base.Track data-slider-track className="h-1.5 grow rounded-full bg-track forced-colors:border" />
          <Base.Thumb
            data-slider-thumb
            aria-valuetext={text.trim()}
            className="size-4 rounded-full bg-thumb focus-ring-field data-disabled:after:absolute data-disabled:after:inset-0.5 data-disabled:after:rounded-full data-disabled:after:bg-track not-data-disabled:hover:shadow-md not-data-disabled:active:shadow-sm pointer-coarse:size-5 forced-colors:border"
          />
        </Base.Control>
        <span aria-hidden className="min-w-12 text-end type-body text-primary tabular-nums">
          {text}
        </span>
      </Base.Root>
    </Field>
  );
}
