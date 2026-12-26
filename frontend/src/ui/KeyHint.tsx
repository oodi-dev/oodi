import { cn } from './cn';
import { KeyCap } from './KeyCap';
import { Text } from './Text';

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
}

/** The viewer handles the keys. Tapping one keeps focus and any open keyboard in place. */
export function KeyHint({ keys, label, disabled, onPress, expanded, controls }: KeyHintProps) {
  const text = <Text variant="supporting">{label}</Text>;
  const single = keys.length === 1 && onPress;
  return (
    <div className="flex flex-none items-center gap-1">
      {keys.map((key) =>
        onPress ? (
          <button
            key={key}
            type="button"
            disabled={disabled}
            tabIndex={-1}
            aria-label={`${key}: ${label}`}
            aria-expanded={expanded}
            aria-controls={controls}
            className={cn(
              'flex flex-none items-center gap-1 rounded-sm py-1 enabled:cursor-pointer enabled:hover:veil-hover disabled:opacity-50 pointer-coarse:min-h-11',
              !single && 'pointer-coarse:px-2',
            )}
            onMouseDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={() => onPress(key)}
          >
            <KeyCap keys={key} />
            {single && text}
          </button>
        ) : (
          <KeyCap key={key} keys={key} />
        ),
      )}
      {!single && text}
    </div>
  );
}
