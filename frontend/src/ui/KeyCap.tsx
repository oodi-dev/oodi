import { cn } from './cn';
import { keyCaps, keyText } from './keys';

/** A key or chord (`esc`, `ctrl+p`, `C-p`), one cap per key, named in words. */
export function KeyCap({ keys, className }: { keys: string; className?: string }) {
  return (
    <span role="img" aria-label={keyText(keys)} className={cn('inline-flex shrink-0 items-center gap-1', className)}>
      {keyCaps(keys).map(({ cap }, i) => (
        <kbd
          key={i}
          aria-hidden
          className="inline-flex min-h-5 min-w-5 items-center justify-center rounded-sm border-b-2 border-border-strong bg-neutral px-1 font-mono text-sm leading-none font-medium text-primary select-none"
        >
          {cap}
        </kbd>
      ))}
    </span>
  );
}
