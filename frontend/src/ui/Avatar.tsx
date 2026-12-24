import { useState } from 'react';
import { cn } from './cn';

/** The first letters of the first and last word. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  // By code point, so an emoji or a rare letter stays whole.
  return letters.map((word) => ([...word][0] ?? '').toLocaleUpperCase()).join('');
}

export interface AvatarProps {
  name: string;
  /** Until it loads, and if it can't, the initials show. */
  src?: string;
  className?: string;
}

/** A person's photo or initials. It is hidden from screen readers, so their name has to be beside it or name its control. */
export function Avatar({ name, src, className }: AvatarProps) {
  const [loaded, setLoaded] = useState<string>();
  const shown = src !== undefined && loaded === src;
  return (
    <span
      aria-hidden
      className={cn(
        'inline-grid size-6 shrink-0 place-items-center overflow-hidden rounded-full bg-neutral text-2xs font-medium text-primary select-none',
        className,
      )}
    >
      {!shown && initials(name)}
      {src !== undefined && (
        <img
          key={src}
          src={src}
          alt=""
          hidden={!shown}
          onLoad={() => setLoaded(src)}
          className="size-full object-cover"
        />
      )}
    </span>
  );
}
