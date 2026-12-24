import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { cn } from './cn';
import { CutOff } from './CutOff';
import { Menu } from './Menu';

export interface BreadcrumbsProps extends ComponentProps<'nav'> {
  /** Such as `Current directory`. */
  label: string;
  /** Without it, they stay on one line, for a container that scrolls or measures them. */
  wrap?: boolean;
}

/** Where the user is, as `Breadcrumb`s from the top down. */
export function Breadcrumbs({ label, wrap = true, className, children, ...props }: BreadcrumbsProps) {
  return (
    <nav aria-label={label} className={cn('min-w-0', className)} {...props}>
      <ol
        // WebKit drops the role of a list without markers.
        role="list"
        data-wrap={wrap || undefined}
        className={cn('group/crumbs flex items-center', wrap ? 'flex-wrap' : 'w-max')}
      >
        {children}
      </ol>
    </nav>
  );
}

const crumb = 'inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm';
const control = 'focus-ring touch-target relative cursor-pointer hover:text-primary hover:underline';

export interface BreadcrumbProps extends Omit<ComponentProps<'li'>, 'onClick'> {
  /** Where the user is now: the last one. */
  current?: boolean;
  /** A page of oodi. */
  to?: string;
  onClick?: () => void;
  /** Opens a menu instead, such as of the other places at this step. */
  menu?: { label: string; items: ReactNode };
}

/** A step. Without `to`, `onClick`, or `menu` it is text, or whatever controls it holds. */
export function Breadcrumb({ current = false, to, onClick, menu, className, children, ...props }: BreadcrumbProps) {
  const text = typeof children === 'string' ? <CutOff className="truncate">{children}</CutOff> : children;
  const look = {
    'aria-current': current ? ('page' as const) : undefined,
    className: cn(
      crumb,
      current ? 'font-medium text-primary' : 'text-secondary',
      (to !== undefined || onClick || menu) && control,
    ),
  };
  return (
    <li
      className={cn(
        'group/crumb flex max-w-full min-w-0 items-center type-body',
        // Else presses reach the line above or below.
        'group-data-wrap/crumbs:pointer-coarse:min-h-11',
        className,
      )}
      {...props}
    >
      <ChevronRight aria-hidden className="mx-0.5 size-3.5 shrink-0 text-secondary group-first/crumb:hidden" />
      {menu ? (
        <Menu
          label={menu.label}
          trigger={
            <button type="button" {...look}>
              {text}
              <ChevronDown aria-hidden className="size-3 shrink-0" />
            </button>
          }
        >
          {menu.items}
        </Menu>
      ) : to !== undefined ? (
        <RouterLink to={to} {...look}>
          {text}
        </RouterLink>
      ) : onClick ? (
        <button type="button" onClick={onClick} {...look}>
          {text}
        </button>
      ) : (
        <span {...look}>{text}</span>
      )}
    </li>
  );
}
