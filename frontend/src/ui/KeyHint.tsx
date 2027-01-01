import { cn } from './cn';
import { keyCaps, keyText } from './keys';

export interface Hint {
  disabled?: boolean;
  keys: string[];
  label: string;
}

interface KeyHintProps extends Hint {
  onPress?: (keys: string) => void;
  /** For a single key that shows and hides the element with the id `controls`. */
  expanded?: boolean;
  controls?: string;
  className?: string;
}

const plain: Record<string, string> = {
  Ctrl: '^',
  '⌃': '^',
  Shift: '⇧',
  Alt: '⌥',
  Esc: 'esc',
  Space: 'space',
  Tab: 'tab',
};

/** `ctrl+a` as `^a`. */
export function chord(keys: string) {
  return keyCaps(keys)
    .map(({ cap }) => plain[cap] ?? cap)
    .join('');
}

/** The armed prefix or a next key in the navigation. */
export function ArmedKey({ keys }: { keys: string }) {
  return (
    <kbd role="img" aria-label={keyText(keys)} className="shrink-0 type-supporting font-mono font-semibold text-accent">
      {chord(keys)}
    </kbd>
  );
}

/** A row's or card's own key, such as its number, beside its title. */
export function PlainKey({ keys, className }: { keys: string; className?: string }) {
  return (
    <kbd
      role="img"
      aria-label={keyText(keys)}
      className={cn('shrink-0 type-supporting font-mono text-secondary select-none', className)}
    >
      {chord(keys)}
    </kbd>
  );
}

/** The viewer handles the keys. Tapping one keeps focus and any open keyboard in place. */
export function KeyHint({ keys, label, disabled, onPress, expanded, controls, className }: KeyHintProps) {
  const text = <span className={disabled ? 'text-disabled' : 'text-secondary'}>{label}</span>;
  const single = keys.length === 1 && onPress;
  return (
    <div
      aria-disabled={disabled || undefined}
      className={cn('btm-sans flex flex-none items-center gap-1.5 whitespace-nowrap type-supporting', className)}
    >
      {keys.map((key) => {
        const mark = (
          <kbd
            key={key}
            role="img"
            aria-label={keyText(key)}
            className={cn('font-mono font-medium select-none', disabled ? 'text-disabled' : 'text-primary')}
          >
            {chord(key)}
          </kbd>
        );
        return onPress ? (
          <button
            key={key}
            type="button"
            disabled={disabled}
            tabIndex={-1}
            aria-label={`${key}: ${label}`}
            aria-expanded={expanded}
            aria-controls={controls}
            className={cn(
              'flex flex-none items-center gap-1.5 rounded-sm py-0.5 enabled:cursor-pointer enabled:hover:veil-hover pointer-coarse:min-h-11',
              !single && 'pointer-coarse:min-w-9 pointer-coarse:justify-center pointer-coarse:px-2',
            )}
            onMouseDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={() => onPress(key)}
          >
            {mark}
            {single && text}
          </button>
        ) : (
          mark
        );
      })}
      {!single && text}
    </div>
  );
}
