import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { cn } from './cn';
import { dotPath, dotStroke, PITCH } from './dots';
import { Heading, Text } from './Text';

const eyes = [
  '   #####     #####   ',
  '  #     #   #     #  ',
  ' #       # #       # ',
  '#   #     #         #',
  '#    #    #         #',
  '#     #   #         #',
  '#    #    #         #',
  '#   #     #  #####  #',
  ' #       # #       # ',
  '  #     #   #     #  ',
  '   #####     #####   ',
];
const mark = dotPath(eyes.flatMap((row, y) => Array.from(row.matchAll(/#/g), ({ index }) => [index, y] as const)));

export interface EmptyStateProps extends Omit<ComponentProps<'div'>, 'title' | 'children'> {
  icon?: ReactNode;
  title: string;
  /** Why it is empty, or what fills it. */
  description?: ReactNode;
  /** The button that does. */
  actions?: ReactNode;
  /** In a section of a page, or for a filter without results. */
  compact?: boolean;
  /** The title's place in the page's outline. */
  level?: 2 | 3 | 4;
}

/** What a list or page shows without content, announced as it appears. `flex-1` centers it in a column. */
export function EmptyState({
  icon,
  title,
  description,
  actions,
  compact = false,
  level = 3,
  className,
  ...props
}: EmptyStateProps) {
  const showEyes = !compact && icon == null;
  const text = useRef<HTMLDivElement>(null);
  const announced = useRef('');
  const [announcement, setAnnouncement] = useState('');
  // It may change, or show, with any render around it.
  useEffect(() => {
    const element = text.current!;
    const shown = element.checkVisibility() ? [...element.children].map((part) => part.textContent).join(' ') : '';
    if (shown === announced.current) return;
    announced.current = shown;
    setAnnouncement(shown);
  });
  useEffect(() => {
    if (!announcement) return;
    // Else it would be there twice.
    const timer = window.setTimeout(() => setAnnouncement(''), 1000);
    return () => window.clearTimeout(timer);
  }, [announcement]);
  return (
    <div
      data-empty-state
      className={cn(
        // For the announcement.
        'relative flex flex-col items-center justify-center text-center',
        compact ? 'gap-2 p-4' : 'gap-3 p-8',
        // Split spare space above and below the content. Each gap replaces 3 units of padding.
        showEyes && 'py-5 after:flex-1',
        className,
      )}
      {...props}
    >
      {showEyes && (
        <div className="@container-size flex w-full flex-1 items-end justify-center">
          <svg
            aria-hidden
            data-terminal-eyes
            className="hidden text-accent forced-colors:text-inherit [@container_(width>=15rem)_and_(height>=4rem)]:block"
            width={eyes[0].length * PITCH}
            height={eyes.length * PITCH}
            {...dotStroke}
          >
            <path d={mark} />
          </svg>
        </div>
      )}
      {icon != null && (
        <span aria-hidden className="text-secondary [&_svg:not([class*='size-'])]:size-6">
          {icon}
        </span>
      )}
      <div ref={text} className="flex max-w-sm flex-col gap-1 wrap-anywhere">
        <Heading level={level} size={compact ? 5 : 4}>
          {title}
        </Heading>
        {description != null && (
          <Text as="div" variant={compact ? 'supporting' : 'body'} color="secondary">
            {description}
          </Text>
        )}
      </div>
      {actions != null && <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div>}
      {/* Screen readers only notice a change in a live region, not a new one with its text. */}
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}
