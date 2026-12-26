// Adapted from shadcn/ui's button; see third-party/shadcn-ui/NOTICE.
import { cva, type VariantProps } from 'class-variance-authority';
import { useId, type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { cn } from './cn';
import { CutOff } from './CutOff';
import { Spinner } from './Spinner';
import { Tooltip, type TooltipProps } from './Tooltip';

const button = cva(
  'focus-ring touch-target relative inline-flex max-w-full min-w-0 shrink-0 items-center justify-center rounded-md whitespace-nowrap ' +
    'type-label select-none not-aria-disabled:cursor-pointer not-aria-disabled:hover:veil-hover ' +
    "not-aria-disabled:active:veil-pressed [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary: 'bg-accent-bg text-on-accent',
        secondary: 'bg-neutral text-primary',
        /** Toolbars and quiet actions. Filled while `aria-pressed`. */
        ghost: 'text-primary aria-pressed:bg-neutral',
        inherit: 'text-inherit',
        destructive:
          'bg-error-muted text-on-error-muted not-aria-disabled:hover:veil-error-hover not-aria-disabled:active:veil-error-pressed',
        /** Over content, such as a terminal. */
        floating: 'bg-popover text-primary shadow-md',
      },
      /** `xs` is only for a button on something small, such as a thumbnail. */
      size: { xs: 'min-h-5', sm: 'min-h-control-sm', md: 'min-h-control-md', lg: 'min-h-control-lg' },
      square: { true: '', false: '' },
      disabled: { true: 'opacity-50' },
    },
    compoundVariants: [
      { square: false, size: 'xs', className: 'px-1' },
      { square: false, size: 'sm', className: 'px-2' },
      { square: false, size: 'md', className: 'px-3' },
      { square: false, size: 'lg', className: 'px-4' },
      { square: true, size: 'xs', className: "min-w-5 [&_svg:not([class*='size-'])]:size-3" },
      { square: true, size: 'sm', className: 'min-w-control-sm' },
      { square: true, size: 'md', className: 'min-w-control-md' },
      { square: true, size: 'lg', className: 'min-w-control-lg' },
    ],
  },
);

type Look = Pick<VariantProps<typeof button>, 'variant' | 'size'>;

interface BaseProps extends Omit<ComponentProps<'button'>, 'title'>, Look {
  /**
   * Its own request runs: it keeps its width and focus, shows a spinner, and
   * ignores presses. Other buttons that wait for the request are `disabled`.
   */
  loading?: boolean;
  /** Ignores presses, but keeps focus, and its tooltip can say why. */
  disabled?: boolean;
  /** The key that does the same (`esc`, `ctrl+p`), shown in the tooltip. */
  shortcut?: string;
}

/** For the components in here whose content is neither a label nor an icon alone. */
export function BaseButton({
  variant,
  size = 'md',
  square = false,
  loading = false,
  disabled = false,
  tooltip,
  tooltipProps,
  shortcut,
  type = 'button',
  className,
  onClick,
  children,
  ...props
}: BaseProps & { square?: boolean; tooltip?: string | false; tooltipProps?: ButtonProps['tooltipProps'] }) {
  const content = useId();
  const inactive = loading || disabled;
  // Not the native `disabled`, which drops focus and hides the tooltip. This also
  // stops Enter in a form's field, which clicks its submit button.
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (!inactive) return onClick?.(event);
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <Tooltip
      {...tooltipProps}
      content={tooltip}
      shortcut={tooltip === false ? undefined : shortcut}
      isLabel={!!tooltip && !!props['aria-label']?.includes(tooltip)}
    >
      <button
        aria-labelledby={loading && !props['aria-label'] ? content : undefined}
        {...props}
        type={type}
        aria-busy={loading || props['aria-busy']}
        aria-disabled={inactive || undefined}
        className={cn(button({ variant, size, square, disabled: disabled && !loading }), className)}
        onClick={handleClick}
      >
        <Content id={content} hidden={loading}>
          {children}
        </Content>
        {loading && (
          <span className="absolute inset-0 grid place-items-center">
            <Spinner size="sm" color="inherit" />
          </span>
        )}
        <span aria-live="polite" className="sr-only">
          {loading && 'Loading'}
        </span>
      </button>
    </Tooltip>
  );
}

/** Invisible while loading, but still holding the width and the accessible name. */
function Content({ id, hidden, children }: { id?: string; hidden?: boolean; children: ReactNode }) {
  return (
    <span id={id} className={cn('flex min-w-0 items-center gap-1.5', hidden && 'opacity-0')}>
      {children}
    </span>
  );
}

const labeled = (icon: ReactNode, label: ReactNode, hasTooltip = false) => (
  <>
    {icon}
    {hasTooltip ? <span className="truncate">{label}</span> : <CutOff className="truncate">{label}</CutOff>}
  </>
);

export interface ButtonProps extends BaseProps {
  icon?: ReactNode;
  /** What the label doesn't say, such as why it is disabled. */
  tooltip?: string;
  /** Where the tooltip goes among other buttons, and whether the pointer goes through it. */
  tooltipProps?: Pick<TooltipProps, 'side' | 'passThrough' | 'onPress'>;
  /** While there is no room for the label, which becomes the tooltip. An `IconButton` instead would lose the focus. */
  iconOnly?: boolean;
}

export function Button({ variant = 'secondary', icon, iconOnly = false, children, ...props }: ButtonProps) {
  if (iconOnly && typeof children === 'string')
    return (
      <BaseButton variant={variant} square tooltip={children} aria-label={children} {...props}>
        {icon}
      </BaseButton>
    );
  return (
    <BaseButton variant={variant} {...props}>
      {labeled(icon, children, !!(props.tooltip || props.shortcut))}
    </BaseButton>
  );
}

export interface IconButtonProps extends Omit<BaseProps, 'children' | 'aria-label' | 'aria-labelledby'> {
  icon: ReactNode;
  /** Its accessible name, and its tooltip. */
  label: string;
  /** Shorter than a label that names its row (`Remove`), or none, as on the phone's controls. */
  tooltip?: string | false;
  tooltipProps?: ButtonProps['tooltipProps'];
}

export function IconButton({ variant = 'ghost', icon, label, tooltip = label, ...props }: IconButtonProps) {
  return (
    <BaseButton variant={variant} square tooltip={tooltip} {...props} aria-label={label}>
      {icon}
    </BaseButton>
  );
}

export interface ButtonLinkProps
  extends Omit<ComponentProps<'a'>, 'title'>, Look, Pick<ButtonProps, 'icon' | 'tooltip' | 'tooltipProps'> {
  /** A page of oodi, instead of `href`. */
  to?: string;
}

/** A link that looks like a button, for a page beside buttons. */
export function ButtonLink({
  variant = 'secondary',
  size = 'md',
  icon,
  tooltip,
  tooltipProps,
  to,
  target,
  rel = target === '_blank' ? 'noopener noreferrer' : undefined,
  className,
  children,
  ...props
}: ButtonLinkProps) {
  const shared = { className: cn(button({ variant, size, square: false }), className), target, rel, ...props };
  const content = <Content>{labeled(icon, children, !!tooltip)}</Content>;
  return (
    <Tooltip {...tooltipProps} content={tooltip} isLabel={!!tooltip && !!props['aria-label']?.includes(tooltip)}>
      {to === undefined ? (
        <a {...shared}>{content}</a>
      ) : (
        <RouterLink {...shared} to={to}>
          {content}
        </RouterLink>
      )}
    </Tooltip>
  );
}
