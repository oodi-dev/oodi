import { cva, type VariantProps } from 'class-variance-authority';
import { KeyGlyph } from './KeyGlyph';
import { cn } from './cn';
import { keyCaps, keyText } from './keys';

const look = cva(
  'inline-flex items-center justify-center rounded-sm border-b-2 border-border-strong bg-neutral font-mono leading-none font-medium text-primary select-none',
  {
    variants: {
      size: {
        md: 'min-h-5 min-w-5 px-1 text-sm',
        /** To be read from afar, as for an audience. */
        lg: 'min-h-8 min-w-8 rounded-md px-2 text-lg',
      },
    },
    defaultVariants: { size: 'md' },
  },
);

/** One key, such as `⌘`, for what names keys itself. */
export function Cap({ size, children }: { children: string } & VariantProps<typeof look>) {
  return (
    <kbd aria-hidden className={look({ size })}>
      <KeyGlyph>{children}</KeyGlyph>
    </kbd>
  );
}

/** A key or chord (`esc`, `ctrl+p`, `C-p`), one cap per key, named in words. */
export function KeyCap({ keys, className }: { keys: string; className?: string }) {
  return (
    <span
      role="img"
      aria-label={keyText(keys)}
      className={cn('inline-flex shrink-0 items-center gap-1 align-middle', className)}
    >
      {keyCaps(keys).map(({ cap }, i) => (
        <Cap key={i}>{cap}</Cap>
      ))}
    </span>
  );
}
