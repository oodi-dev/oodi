import { cva, type VariantProps } from 'class-variance-authority';
import { X } from 'lucide-react';
import type { AnchorHTMLAttributes, HTMLAttributes, ReactNode, Ref } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { cn } from './cn';
import { StateDot, type DotShape } from './StateDot';

const token = cva(
  'inline-flex min-h-5 w-fit max-w-full min-w-0 shrink-0 items-center gap-1 rounded-sm px-1.5 type-supporting font-medium ' +
    "whitespace-nowrap tabular-nums forced-colors:border [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3",
  {
    variants: {
      color: {
        gray: 'bg-gray-subtle text-gray-vivid',
        blue: 'bg-blue-subtle text-blue-vivid',
        cyan: 'bg-cyan-subtle text-cyan-vivid',
        green: 'bg-green-subtle text-green-vivid',
        orange: 'bg-orange-subtle text-orange-vivid',
        purple: 'bg-purple-subtle text-purple-vivid',
        red: 'bg-red-subtle text-red-vivid',
        teal: 'bg-teal-subtle text-teal-vivid',
        yellow: 'bg-yellow-subtle text-yellow-vivid',
      },
    },
  },
);

interface Look extends VariantProps<typeof token> {
  icon?: ReactNode;
  /** A state named by the label. */
  shape?: DotShape;
  /** After the label, such as a count. */
  meta?: ReactNode;
  /** Its text. */
  children: string;
  /** Leaves only the icon, and the label to screen readers. */
  hideLabel?: boolean;
}

type Plain = Omit<HTMLAttributes<HTMLElement>, 'color' | 'children'> & {
  ref?: Ref<HTMLElement>;
  /** Adds a button that takes it away, such as a filter. */
  onRemove?: () => void;
  to?: never;
  href?: never;
};
type Linked = Omit<AnchorHTMLAttributes<HTMLElement>, 'color' | 'children' | 'href'> & {
  ref?: Ref<HTMLElement>;
  onRemove?: never;
} & (
    | { /** A page of oodi. */ to: string; href?: never }
    | { /** Another site, in a new tab. */ href: string; to?: never }
  );

export type TokenProps = Look & (Plain | Linked);

/**
 * A short fact in a toolbar or beside a name: a mode, a scope, a branch, or a state with its dot.
 * What the user should notice, and counts, are a `Badge`.
 */
export function Token({
  color = 'gray',
  icon,
  shape,
  meta,
  children,
  hideLabel = false,
  onRemove,
  to,
  href,
  className,
  ref,
  ...props
}: TokenProps) {
  const isLink = to !== undefined || href !== undefined;
  const shared = {
    ...props,
    'data-color': color,
    className: cn(
      token({ color }),
      // A line, as the text doesn't read on a tint over its tint.
      isLink && 'focus-ring touch-target relative inset-ring-current hover:inset-ring active:inset-ring-2',
      className,
    ),
  };
  const content = (
    <>
      {icon}
      <span className={hideLabel ? 'sr-only' : 'truncate'}>{children}</span>
      {shape && <StateDot shape={shape} className="text-inherit" />}
      {meta}
    </>
  );
  if (to !== undefined)
    return (
      <RouterLink ref={ref as Ref<HTMLAnchorElement>} to={to} {...shared}>
        {content}
      </RouterLink>
    );
  if (href !== undefined)
    return (
      <a ref={ref as Ref<HTMLAnchorElement>} href={href} target="_blank" rel="noopener noreferrer" {...shared}>
        {content}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  return (
    <span ref={ref} {...shared}>
      {content}
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${children}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          className="focus-ring touch-target relative -me-1 grid size-4 shrink-0 cursor-pointer place-items-center rounded-sm hover:veil-hover active:veil-pressed pointer-coarse:w-8"
        >
          <X aria-hidden />
        </button>
      )}
    </span>
  );
}
