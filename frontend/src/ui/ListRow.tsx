// Adapted from shadcn/ui's item; see third-party/shadcn-ui/NOTICE.
import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import { cn } from './cn';
import { CutOff } from './CutOff';

export interface ListProps extends ComponentProps<'ul'> {
  /** Lines between the rows, as in settings. Rows that don't open are flush with the list's edges. */
  divided?: boolean;
}

/** `ListRow`s. Name it with `aria-label`, or `aria-labelledby` and its heading. */
export function List({ divided = false, className, ...props }: ListProps) {
  return (
    <ul
      // WebKit drops the role of a list without markers.
      role="list"
      data-divided={divided || undefined}
      className={cn('group/list flex flex-col', divided && 'divide-y divide-border', className)}
      {...props}
    />
  );
}

export interface ListRowProps extends Omit<ComponentProps<'li'>, 'title' | 'children' | 'onClick'> {
  /** An icon, avatar, or dot before the text. */
  media?: ReactNode;
  /** A string is cut off after one line. Other content lays itself out, here and in `description`. */
  title: ReactNode;
  description?: ReactNode;
  /** After the text: an age, a badge, a key. No controls. */
  meta?: ReactNode;
  /** The row's own controls, with whatever wraps together with them. */
  actions?: ReactNode;
  /** Opens the row. Everything but `actions` is one button, so no control is inside another. */
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** The action's name when the content alone doesn't name it. */
  actionLabel?: string;
  selected?: boolean;
  /** Ignores presses, but keeps focus. */
  disabled?: boolean;
  /** `start` puts the rest on the first line of a longer text. */
  align?: 'center' | 'start';
  /** Gives `actions` a line of their own where the row is narrower than 42rem. */
  wrap?: boolean;
}

const line = (text: ReactNode, className?: string) =>
  typeof text === 'string' ? (
    <CutOff className={cn('truncate', className)}>{text}</CutOff>
  ) : (
    <span className={className}>{text}</span>
  );

export function ListRow({
  media,
  title,
  description,
  meta,
  actions,
  onClick,
  actionLabel,
  selected = false,
  disabled = false,
  align = 'center',
  wrap = false,
  className,
  ...props
}: ListRowProps) {
  const start = align === 'start';
  const slot = cn('flex shrink-0 items-center gap-1', start && 'min-h-lh');
  const current = selected || undefined;
  const body = cn(
    'flex min-w-0 flex-1 gap-2 px-2 py-1.5 text-start type-body text-primary',
    start ? 'items-start' : 'items-center',
    disabled && 'opacity-50',
    wrap && '@max-2xl:basis-full',
  );
  const content = (
    <>
      {media != null && <span className={slot}>{media}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        {line(title)}
        {description != null && line(description, 'type-supporting text-secondary')}
      </span>
      {meta != null && <span className={slot}>{meta}</span>}
    </>
  );
  return (
    <li
      aria-current={onClick ? undefined : current}
      className={cn(
        'rounded-md group-data-divided/list:rounded-none',
        selected && 'bg-accent-muted on-selected',
        wrap && '@container',
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          'flex',
          start ? 'items-start' : 'items-center',
          wrap && '@max-2xl:flex-wrap',
          // Else a small control's `touch-target` reaches over the next row's.
          actions != null && 'pointer-coarse:min-h-11',
        )}
      >
        {onClick ? (
          <button
            type="button"
            aria-label={actionLabel}
            aria-current={current}
            aria-disabled={disabled || undefined}
            className={cn(
              body,
              'focus-ring-inset rounded-md not-aria-disabled:cursor-pointer not-aria-disabled:hover:veil-hover ' +
                'not-aria-disabled:active:veil-pressed pointer-coarse:min-h-11',
            )}
            onClick={disabled ? undefined : onClick}
          >
            {content}
          </button>
        ) : (
          <div className={cn(body, 'group-data-divided/list:px-0')}>{content}</div>
        )}
        {actions != null && (
          <div
            className={cn(
              'flex shrink-0 items-center gap-1 py-0.5 pe-2',
              !onClick && 'group-data-divided/list:pe-0',
              wrap && 'min-w-0 @max-2xl:basis-full @max-2xl:flex-wrap @max-2xl:ps-2 @max-2xl:pb-1.5',
              // The same between the lines.
              wrap && 'pointer-coarse:gap-y-4 pointer-coarse:@max-2xl:py-2',
              wrap && !onClick && '@max-2xl:group-data-divided/list:ps-0',
            )}
          >
            {actions}
          </div>
        )}
      </div>
    </li>
  );
}
