import { cva } from 'class-variance-authority';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import {
  createContext,
  useContext,
  useId,
  type ComponentProps,
  type MouseEventHandler,
  type ReactNode,
  type Ref,
} from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { IconButton } from './Button';
import { ArmedKey } from './KeyHint';
import { cn } from './cn';
import { CutOff } from './CutOff';
import { Dialog } from './Dialog';
import { Divider } from './Divider';
import { Tooltip } from './Tooltip';

const Layout = createContext<'rail' | 'sidebar' | 'drawer'>('sidebar');

/** Whether the navigation around is a rail of icons. The drawer never is. */
export const useRail = () => useContext(Layout) === 'rail';

/** Inset boundaries in the expanded desktop sidebar. */
export function NavDivider({ className }: { className?: string }) {
  return useContext(Layout) === 'sidebar' ? <Divider className={cn('btm-nav-divider mx-2 w-auto', className)} /> : null;
}

export interface SideNavProps extends Omit<ComponentProps<'nav'>, 'children' | 'ref' | 'className'> {
  /** Only icons. */
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  /** Where there is no room for it beside the page: over the whole window, while `open`. */
  drawer: { open: boolean; onClose: () => void } | null;
  /** Stays above the items, such as the account. */
  header?: ReactNode;
  /** `NavSection`s. */
  children: ReactNode;
  /** Stays below the items. */
  footer?: ReactNode;
  /** `IconButton`s below that, in a row. */
  actions: ReactNode;
}

/** The app's navigation, beside the page as a list or rail, or in a drawer. */
export function SideNav({
  collapsed,
  onCollapsedChange,
  drawer,
  header,
  children,
  footer,
  actions,
  ...props
}: SideNavProps) {
  if (drawer)
    return (
      <Dialog
        open={drawer.open}
        onClose={drawer.onClose}
        fullscreen="always"
        flush
        aria-label="Navigation"
        className="btm-side-nav"
      >
        <Layout value="drawer">
          <div className="flex min-h-12 shrink-0 items-center gap-2 border-b border-border px-2">
            <div className="flex min-w-0 flex-1">{header}</div>
            <IconButton icon={<X />} label="Close navigation" tooltip={false} onClick={drawer.onClose} />
          </div>
          <nav
            aria-label="Navigation"
            {...props}
            className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain p-2"
          >
            {children}
            <div className="flex shrink-0 flex-col gap-2 pt-2">
              {footer}
              <div className="flex gap-1">{actions}</div>
            </div>
          </nav>
        </Layout>
      </Dialog>
    );
  return (
    <Layout value={collapsed ? 'rail' : 'sidebar'}>
      <nav
        aria-label="Navigation"
        {...props}
        className={cn(
          'btm-side-nav btm-toolbar-glass box-content flex h-full shrink-0 flex-col border-e border-border',
          collapsed ? 'btm-side-nav-collapsed w-12' : 'w-65',
        )}
      >
        {header != null && <div className="flex shrink-0 items-center px-2 py-2">{header}</div>}
        <div
          className={cn(
            'flex flex-1 flex-col overflow-x-hidden overflow-y-auto px-2 pb-1',
            footer ? 'min-h-30' : 'min-h-0',
            footer && !collapsed && '@container-size/sidebar pointer-coarse:@container-size/sidebar-touch',
            header != null ? 'pt-1' : 'pt-2',
            collapsed && 'items-center',
          )}
        >
          {children}
        </div>
        <div className={cn('flex min-h-0 flex-col gap-2 px-2 pb-2', collapsed ? 'items-center' : 'pt-1')}>
          {footer}
          {/* On the rail, what expands it is at the bottom, but still the first that Tab reaches. */}
          <div
            className={cn(
              'flex shrink-0 gap-1',
              collapsed && 'flex-col-reverse pointer-coarse:gap-4 pointer-coarse:py-1',
            )}
          >
            <IconButton
              size="sm"
              icon={collapsed ? <ChevronRight /> : <ChevronLeft />}
              label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!collapsed}
              onClick={() => onCollapsedChange(!collapsed)}
            />
            {actions}
          </div>
        </div>
      </nav>
    </Layout>
  );
}

/** A status reading that opens its page. */
export function NavStatusLink({ className, ...props }: ComponentProps<typeof RouterLink>) {
  return (
    <RouterLink
      className={cn(
        'focus-ring-inset flex shrink-0 items-center rounded-sm text-primary hover:veil-hover active:veil-pressed pointer-coarse:min-h-11',
        className,
      )}
      {...props}
    />
  );
}

export interface NavSectionProps {
  /** Its name, for screen readers unless it is `shown`. */
  title: string;
  shown?: boolean;
  /** `NavItem`s. */
  children: ReactNode;
}

export function NavSection({ title, shown = false, children }: NavSectionProps) {
  const id = useId();
  const rail = useRail();
  return (
    <div role="group" aria-labelledby={id} className={cn('flex shrink-0 flex-col gap-0.5', rail && 'items-center')}>
      <span id={id} className={shown ? 'px-2 py-1 type-supporting font-semibold text-secondary' : 'sr-only'}>
        {title}
      </span>
      {children}
    </div>
  );
}

const item = cva(
  'focus-ring-inset relative flex shrink-0 cursor-pointer items-center gap-2 rounded-md text-start type-body text-primary select-none ' +
    "[&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      // On touchscreens the room between them is theirs.
      rail: { true: 'touch-target size-8 justify-center pointer-coarse:my-1.5', false: 'w-full min-w-0 px-2' },
      size: { sm: '', md: '' },
      selected: {
        true: 'bg-neutral font-medium forced-colors:outline',
        false: 'hover:veil-hover active:veil-pressed',
      },
    },
    compoundVariants: [
      { rail: false, size: 'md', className: 'min-h-control-md pointer-coarse:min-h-11' },
      { rail: false, size: 'sm', className: 'min-h-control-sm pointer-coarse:min-h-11' },
    ],
  },
);

export interface NavItemProps {
  label: string;
  /** A count or summary, said after the label. The rail shows it in the tooltip, which has no room for `meta`. */
  details?: string;
  /** More than the row shows, where it isn't a rail. */
  tooltip?: string;
  icon?: ReactNode;
  /** At the end: a count. No controls. */
  meta?: ReactNode;
  /** Visual only. Keep the count's space and accessible name. */
  armedKey?: string;
  /** Shown instead of the icon and label, which still names it. */
  children?: ReactNode;
  selected?: boolean;
  size?: 'sm' | 'md';
  mono?: boolean;
  /** A page of oodi. Without it, a button. */
  to?: string;
  onClick?: MouseEventHandler<HTMLElement>;
  ref?: Ref<HTMLElement>;
}

/** Other props, such as `data-*`, go to the link or button. */
export function NavItem({
  label,
  details,
  tooltip,
  icon,
  meta,
  armedKey,
  children,
  selected = false,
  size = 'md',
  mono = false,
  to,
  ref,
  ...props
}: NavItemProps & Record<`data-${string}`, string | undefined>) {
  const rail = useRail();
  const shared = {
    ...props,
    'aria-label': details ? `${label}, ${details}` : rail || children ? label : undefined,
    'aria-current': selected ? ('page' as const) : undefined,
    className: cn(item({ rail, size, selected }), mono && 'btm-mono'),
  };
  const Label = tooltip ? 'span' : CutOff;
  const mark = icon && <span className="flex shrink-0 text-secondary">{icon}</span>;
  const content = rail
    ? mark
    : (children ?? (
        <>
          {mark}
          <Label className="min-w-0 flex-1 truncate">{label}</Label>
          {meta != null && <span className={cn('flex shrink-0 items-center', armedKey && 'invisible')}>{meta}</span>}
          {armedKey && (
            <span aria-hidden className="absolute end-2 flex">
              <ArmedKey keys={armedKey} />
            </span>
          )}
        </>
      ));
  return (
    <Tooltip content={rail ? (details ? `${label} · ${details}` : label) : tooltip} isLabel side="right">
      {to === undefined ? (
        <button ref={ref as Ref<HTMLButtonElement>} type="button" {...shared}>
          {content}
        </button>
      ) : (
        <RouterLink ref={ref as Ref<HTMLAnchorElement>} to={to} {...shared}>
          {content}
        </RouterLink>
      )}
    </Tooltip>
  );
}
