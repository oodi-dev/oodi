// Adapted from shadcn/ui's slider. See third-party/shadcn-ui/NOTICE.
import { Slider as Base } from '@base-ui/react/slider';
import { useRef } from 'react';
import { cn } from './cn';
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

interface Press {
  id: number;
  x: number;
  y: number;
  tap?: number;
  scrolling?: boolean;
}

/** One bounded value. The thumb reads against the same track on both sides. */
export function Slider({ min, max, step = 1, value, onChange, formatValue = String, disabled, ...field }: SliderProps) {
  const text = formatValue(value);
  const press = useRef<Press | null>(null);
  return (
    <Field {...field}>
      <Base.Root
        min={min}
        max={max}
        step={step}
        largeStep={10 * step}
        value={value}
        onValueChange={(next, details) => {
          const pending = press.current;
          if (pending && (details.reason === 'track-press' || details.reason === 'drag')) {
            // Base UI computes the tap value on press, before the browser knows whether to scroll.
            if (details.reason === 'track-press') pending.tap = next;
            details.cancel();
            return;
          }
          onChange(next);
        }}
        disabled={disabled}
        thumbAlignment="edge"
        className="flex min-w-0 items-center gap-2"
      >
        <Base.Control
          className="relative flex h-control-sm min-w-0 flex-1 touch-pan-y touch-pinch-zoom items-center select-none not-data-disabled:cursor-pointer pointer-coarse:h-11"
          // Use pointer events alone. Base UI's native touch listener keeps dragging after pointercancel.
          onTouchStartCapture={(event) => event.stopPropagation()}
          onPointerDown={(event) => {
            if (event.pointerType === 'mouse' || disabled || event.button !== 0) return;
            // A second finger can start a pinch before the browser cancels both pointers.
            if (!event.isPrimary) {
              if (press.current) press.current.scrolling = true;
              event.preventBaseUIHandler();
              return;
            }
            press.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          }}
          onPointerMove={(event) => {
            const pending = press.current;
            if (!pending || pending.id !== event.pointerId || pending.scrolling) return;
            const dx = Math.abs(event.clientX - pending.x);
            const dy = Math.abs(event.clientY - pending.y);
            // Ignore small movements while tapping. Only a horizontal drag changes the value live.
            if (Math.max(dx, dy) < 8) return;
            if (dx > dy) press.current = null;
            else pending.scrolling = true;
          }}
          onPointerUp={(event) => {
            const pending = press.current;
            if (!pending || pending.id !== event.pointerId) return;
            press.current = null;
            if (!disabled && !pending.scrolling && pending.tap != null) onChange(pending.tap);
          }}
          onPointerCancel={() => {
            press.current = null;
          }}
        >
          <Base.Track data-slider-track className="h-1.5 grow rounded-full bg-track forced-colors:border" />
          <Base.Thumb
            data-slider-thumb
            aria-valuetext={text.trim()}
            className={cn(
              'size-4 rounded-full bg-thumb focus-ring-field pointer-coarse:size-5 forced-colors:border',
              'not-data-disabled:hover:shadow-md not-data-disabled:active:shadow-sm',
              'after:absolute after:rounded-full data-disabled:after:inset-0.5 data-disabled:after:bg-track',
              'forced-colors:not-data-disabled:after:inset-0 forced-colors:not-data-disabled:after:bg-[CanvasText]',
            )}
          />
        </Base.Control>
        <span aria-hidden className="min-w-12 text-end type-body text-primary tabular-nums">
          {text}
        </span>
      </Base.Root>
    </Field>
  );
}
