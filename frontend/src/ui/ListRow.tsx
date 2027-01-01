// Adapted from shadcn/ui's item; see third-party/shadcn-ui/NOTICE.
import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import { cn } from './cn';
import { CutOff } from './CutOff';

export interface ListProps extends ComponentProps<'ul'> {
  /** Lines between the rows, as in settings. Rows that don't open are flush with the list's edges. */
  divided?: boolean;
  mono?: boolean;
}

/** `ListRow`s. Name it with `aria-label`, or `aria-labelledby` and its heading. */
export function List({ mono, divided = false, className, ...props }: ListProps) {
  return (
    <ul
      // WebKit drops the role of a list without markers.
      role="list"
      data-divided={divided || undefined}
      className={cn('group/list flex flex-col', mono && 'btm-mono', divided && 'divide-y divide-border', className)}
      {...props}
    />
  );
}

export interface ListRowProps extends Omit<ComponentProps<'li'>, 'title' | 'children' | 'onClick'> {
  /** An icon, avatar, or dot before the text. */
  media?: ReactNode;
  /** A string is cut off after one line, or wraps in an option. Other content lays itself out, here and in `description`. */
  title: ReactNode;
  description?: ReactNode;
  /** After the text: an age, a badge, a key. No controls. */
  meta?: ReactNode;
  /** The row's own controls, with whatever wraps together with them. */
  actions?: ReactNode;
  /** A column at the row's end, beside the text also with `wrap`: an age, above a link of the row's. */
  end?: ReactNode;
  /**
   * Opens the row. Everything but `actions` and `end` is one button, so no control is inside another.
   * With `role="option"` the row itself takes it, as the keyboard is in a field, and `meta` goes
   * below the text where there is no room beside it.
   */
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  /** The action's name when the content alone doesn't name it. */
  actionLabel?: string;
  /** Single-line summaries. Clickable rows keep their touch height. */
  dense?: boolean;
  selected?: boolean;
  /** Marks the keyboard's place, for a list whose keys go to a text field. */
  cursor?: boolean;
  /** Ignores presses, but keeps focus. */
  disabled?: boolean;
  /** `start` puts the rest on the first line of a longer text. */
  align?: 'center' | 'start';
  /** Gives `actions` a line of their own where the row is narrower than 42rem, or the window than 48rem. */
  wrap?: boolean;
}

const line = (text: ReactNode, wraps: boolean, className?: string) =>
  typeof text === 'string' && !wraps ? (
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
  end,
  onClick: onPress,
  actionLabel,
  dense = false,
  selected = false,
  cursor = false,
  disabled = false,
  align = 'center',
  wrap = false,
  className,
  ...props
}: ListRowProps) {
  const start = align === 'start';
  const option = props.role === 'option';
  const onClick = option ? undefined : onPress;
  const inactive = option && disabled;
  const slot = cn('flex shrink-0 items-center gap-1', start && 'min-h-lh');
  const current = selected || undefined;
  const body = cn(
    'flex min-w-0 flex-1 gap-2 px-2 text-start text-primary',
    dense ? 'type-supporting leading-tight' : 'py-1.5 type-body',
    start ? 'items-start' : 'items-center',
    disabled && 'opacity-50',
    wrap && end == null && 'narrow-row:basis-full',
    option && 'rounded-md pointer-coarse:min-h-11',
    option && !disabled && 'cursor-pointer hover:veil-hover active:veil-pressed',
  );
  // The button reaches over `end` too. The text is above that, so it still shows in full on hover.
  const extended = end != null && !!onClick;
  const text = (
    <span
      className={cn(
        'flex min-w-0 flex-col',
        // From its full width, so `meta` wraps before the text does.
        option ? 'flex-auto wrap-anywhere' : 'flex-1',
        extended && 'relative z-20',
      )}
    >
      {line(title, option)}
      {description != null && line(description, option, 'type-supporting text-secondary')}
    </span>
  );
  const content = (
    <>
      {media != null && <span className={slot}>{media}</span>}
      {option ? (
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          {text}
          {meta != null && <span className="ms-auto flex min-w-0 items-center gap-1">{meta}</span>}
        </span>
      ) : (
        <>
          {text}
          {meta != null && <span className={slot}>{meta}</span>}
        </>
      )}
    </>
  );
  return (
    <li
      aria-current={onClick || option ? undefined : current}
      onClick={option && !disabled ? onPress : undefined}
      className={cn(
        'rounded-md group-data-divided/list:rounded-none',
        selected && 'bg-accent-muted on-selected focus-within:bg-selection-focus',
        cursor && 'keyboard-cursor',
        wrap && '@container',
        // A press on the text at the end is on the row's button too (below), but not one on a control.
        extended && 'lift-controls relative isolate',
        extended &&
          !disabled &&
          'hover:not-active:has-[>div>button:hover]:veil-hover has-[>div>button:active]:veil-pressed',
        extended && !selected && 'has-[>div>button:focus-visible]:inset-focus-outline',
        selected && !cursor && 'forced-colors:inset-focus-outline',
        selected && !cursor && onClick && 'forced-colors:not-focus-within:outline-dashed',
        className,
      )}
      {...props}
      // After Base UI's.
      {...(inactive && { 'aria-disabled': true })}
    >
      <div
        className={cn(
          'flex',
          start ? 'items-start' : 'items-center',
          wrap && 'narrow-row:flex-wrap',
          // Else a small control's `touch-target` reaches over the next row's.
          (actions != null || end != null) && 'pointer-coarse:min-h-11',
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
              'rounded-md not-aria-disabled:cursor-pointer pointer-coarse:min-h-11',
              extended
                ? 'static after:absolute after:inset-0 after:z-10'
                : 'not-aria-disabled:hover:veil-hover not-aria-disabled:active:veil-pressed',
              extended || selected ? 'outline-none' : 'focus-ring-inset',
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
              wrap &&
                'min-w-0 narrow-row:order-last narrow-row:basis-full narrow-row:flex-wrap narrow-row:ps-2 narrow-row:pb-1.5',
              // The same between the lines.
              wrap && 'pointer-coarse:gap-y-4 pointer-coarse:narrow-row:py-2',
              wrap && !onClick && 'narrow-row:group-data-divided/list:ps-0',
            )}
          >
            {actions}
          </div>
        )}
        {end != null && (
          <div
            className={cn(
              'flex shrink-0 flex-col items-end gap-1 py-1.5 pe-2',
              !onClick && 'group-data-divided/list:pe-0',
            )}
          >
            {end}
          </div>
        )}
      </div>
    </li>
  );
}
