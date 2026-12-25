// Adapted from shadcn/ui's dropdown-menu and context-menu; see third-party/shadcn-ui/NOTICE.
import { ContextMenu as BaseContextMenu } from '@base-ui/react/context-menu';
import { Menu as Base } from '@base-ui/react/menu';
import { Check, Search } from 'lucide-react';
import {
  useEffect,
  useRef,
  type ComponentProps,
  type FocusEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { cn } from './cn';
import { TextInput } from './Field';
import { isComposing } from './keys';
import { invokerIn } from './layers';
import { usePopup, type OpenState, type Placement } from './popup';
import { option, optionGroup } from './surface';

/** Whether a trigger's button is loading or disabled, which ignores clicks only. */
export const isInactive = (trigger: ReactElement) => {
  const { disabled, loading } = trigger.props as { disabled?: boolean; loading?: boolean };
  return !!(disabled || loading);
};

/** A field above a menu's items. The caller leaves out those that don't match. */
export interface MenuFilter {
  /** Such as `Filter sessions`. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** What Enter presses, and Down goes to. Without one, Down goes to the first item. */
  target: RefObject<HTMLDivElement | null>;
  ref?: RefObject<HTMLInputElement | null>;
}

export interface MenuProps extends Placement, OpenState {
  /** Names the menu, and titles its sheet on phones. Usually the trigger's label. */
  label: string;
  /** The button that opens it. */
  trigger: ReactElement;
  /** Above the items: what the menu is about, such as an account. No controls but a `ScrollArea`. */
  header?: ReactNode;
  /** Has the focus first. Only a `MenuRadioGroup` with `scrolls` then scrolls. */
  filter?: MenuFilter;
  /** `MenuItem`s, and their groups. */
  children: ReactNode;
  /** Opens as a sheet at any size, as in the phone's navigation drawer. */
  sheet?: boolean;
  /** The panel's width, such as `w-80`. As wide as its items without. */
  className?: string;
}

export function Menu({
  label,
  trigger,
  header,
  filter,
  children,
  sheet = false,
  side = 'bottom',
  align = 'start',
  className,
  ...state
}: MenuProps) {
  const popup = usePopup({ ...state, label, sheet: sheet ? 'always' : true, inactive: isInactive(trigger) });
  return (
    <Base.Root open={popup.open} onOpenChange={popup.change} modal={false} highlightItemOnHover={!filter}>
      <Base.Trigger ref={popup.trigger} render={trigger} />
      <Base.Portal {...popup.portal}>
        <Base.Positioner {...popup.positioner} side={side} align={align}>
          <Panel {...{ popup, label, header, filter, className }}>{children}</Panel>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

function Panel({
  popup,
  label,
  header,
  filter,
  className,
  children,
}: Pick<MenuProps, 'label' | 'header' | 'filter' | 'className' | 'children'> & {
  popup: Pick<ReturnType<typeof usePopup>, 'panel' | 'sheet'>;
}) {
  const filtering = useFilter(filter);
  const element = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  // Base UI keeps the place that the focused item had after one above it came or went. It numbers them after this.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const item = document.activeElement;
      if (!element.current?.contains(item) || !item?.matches('[role^="menuitem"]:not([data-highlighted])')) return;
      item.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    return () => cancelAnimationFrame(frame);
  });
  return (
    <Base.Popup
      ref={element}
      {...filtering?.popup}
      // Base UI closes the menu on Shift+Tab. A header that scrolls is a tab stop, then the filter, then the items.
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const from = event.target as HTMLElement;
        const stop =
          event.shiftKey &&
          !top.current?.contains(from) &&
          !filtering?.fromItem(from) &&
          top.current?.querySelector<HTMLElement>('[tabindex="0"]');
        if (!stop && !filtering) return;
        event.preventDefault();
        event.preventBaseUIHandler();
        if (stop) return stop.focus();
        event.stopPropagation();
        filtering?.tab(from);
      }}
      aria-label={label}
      className={cn(
        popup.panel,
        'min-w-40 p-1',
        // The pointer doesn't move the focus out of the field, so items show it themselves.
        filter && 'flex flex-col overflow-hidden *:shrink-0 [&_[role^=menuitem]:not([data-disabled]):hover]:veil-hover',
        !popup.sheet && className,
      )}
    >
      {header != null && (
        <div
          ref={top}
          role="presentation"
          className="mb-1 border-b border-border px-2 pt-1 pb-2"
          // What scrolls in it has keys that the items would take.
          onKeyDown={(event) => event.key !== 'Escape' && event.key !== 'Tab' && event.stopPropagation()}
        >
          {header}
        </div>
      )}
      {filtering?.field}
      {children}
    </Base.Popup>
  );
}

/** Base UI gives the focus to an item on open, and takes letters, Home, and End for its items. */
function useFilter(filter: MenuFilter | undefined) {
  const own = useRef<HTMLInputElement>(null);
  const used = useRef(false);
  if (!filter) return null;
  const { label, value, onChange, target, ref: input = own } = filter;
  const use = () => {
    used.current = true;
  };
  const intoItems = (from: HTMLElement) =>
    (
      target.current ??
      from.closest('[role="menu"]')?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')
    )?.focus();
  return {
    popup: {
      initialFocus: input,
      onPointerDownCapture: use,
      onKeyDownCapture: use,
      onFocus: ({ target }: FocusEvent) => {
        if (!used.current && target !== input.current) input.current?.focus();
      },
    },
    fromItem: (from: HTMLElement) => from.closest('[role^="menuitem"]') !== null,
    tab: (from: HTMLElement) => (from === input.current ? intoItems(from) : input.current?.focus()),
    field: (
      <TextInput
        ref={input}
        size="sm"
        label={label}
        hideLabel
        placeholder={label}
        icon={<Search className="size-4" />}
        value={value}
        onChange={onChange}
        className="mb-1 border-b border-border px-1 pt-1 pb-2"
        onKeyDown={(event) => {
          if (event.key === 'Escape' || event.key === 'Tab') return;
          event.stopPropagation();
          if (isComposing(event.nativeEvent) || (event.key !== 'ArrowDown' && event.key !== 'Enter')) return;
          event.preventDefault();
          if (event.key === 'Enter') target.current?.click();
          else intoItems(event.currentTarget);
        }}
      />
    ),
  };
}

export interface ContextMenuProps extends Omit<ComponentProps<'div'>, 'children'> {
  label: string;
  /** `MenuItem`s, and their groups. */
  items: ReactNode;
  disabled?: boolean;
  /** What to press with the right button, or hold on a touchscreen. */
  children: ReactNode;
}

/** The same actions need another way in, as nothing shows that this one is there. */
export function ContextMenu({ label, items, disabled = false, children, ...props }: ContextMenuProps) {
  const popup = usePopup<HTMLDivElement>({ label, sheet: true, inactive: disabled });
  return (
    <BaseContextMenu.Root
      open={popup.open}
      onOpenChange={(open, details) => {
        if (open && !disabled) {
          // Base UI returns the focus to what has it now. Safari doesn't focus a pressed button.
          popup.invoker.current = invokerIn(popup.trigger.current);
          popup.invoker.current?.focus({ preventScroll: true });
        }
        popup.change(open, details);
      }}
      disabled={disabled}
    >
      <BaseContextMenu.Trigger ref={popup.trigger} {...props}>
        {children}
      </BaseContextMenu.Trigger>
      <BaseContextMenu.Portal {...popup.portal}>
        <BaseContextMenu.Positioner {...popup.positioner} sideOffset={0}>
          <Panel popup={popup} label={label}>
            {items}
          </Panel>
        </BaseContextMenu.Positioner>
      </BaseContextMenu.Portal>
    </BaseContextMenu.Root>
  );
}

interface Content {
  icon?: ReactNode;
  children: ReactNode;
  /** A second line, such as why the item is disabled. */
  description?: ReactNode;
  /** At the end: a `KeyCap` or an age. No controls. */
  meta?: ReactNode;
  /** Shows a long name in full, for a sheet that lists places. */
  wraps?: boolean;
}

const content = ({ icon, children, description, meta, wraps }: Content) => (
  <>
    {icon}
    <span className="flex min-w-0 flex-1 flex-col">
      <span className={wraps ? 'wrap-anywhere' : 'truncate'}>{children}</span>
      {description != null && <span className="type-supporting text-secondary">{description}</span>}
    </span>
    {meta != null && <span className="flex shrink-0 items-center gap-1 text-secondary">{meta}</span>}
  </>
);

type ItemProps = Omit<ComponentProps<'div'>, 'children' | 'className' | 'style'> & Content & { disabled?: boolean };

export interface MenuItemProps extends ItemProps {
  destructive?: boolean;
  /** A page of oodi that it opens. Never disabled. */
  to?: string;
}

export function MenuItem({
  icon,
  children,
  description,
  meta,
  wraps,
  destructive = false,
  to,
  ...props
}: MenuItemProps) {
  const inner = content({ icon, children, description, meta, wraps });
  if (to !== undefined) {
    const { disabled: _, ...link } = props;
    return (
      <Base.LinkItem closeOnClick className={option} {...(link as ComponentProps<'a'>)} render={<RouterLink to={to} />}>
        {inner}
      </Base.LinkItem>
    );
  }
  return (
    <Base.Item className={cn(option, destructive && 'text-error')} {...props}>
      {inner}
    </Base.Item>
  );
}

const indicator = 'flex size-4 shrink-0 items-center';

export interface MenuCheckboxItemProps extends Omit<ItemProps, 'onChange' | 'icon' | 'wraps'> {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** Turns something on or off, and leaves the menu open. */
export function MenuCheckboxItem({ checked, onChange, children, description, meta, ...props }: MenuCheckboxItemProps) {
  return (
    <Base.CheckboxItem checked={checked} onCheckedChange={(next) => onChange(next)} className={option} {...props}>
      <span className={indicator}>
        <Base.CheckboxItemIndicator render={<Check />} />
      </span>
      {content({ children, description, meta })}
    </Base.CheckboxItem>
  );
}

export interface MenuRadioGroupProps<T extends string> {
  /** Shown above the items. */
  label?: string;
  hideLabel?: boolean;
  /** Takes the height that the menu's other items leave, and scrolls. */
  scrolls?: boolean;
  ref?: Ref<HTMLDivElement>;
  value: T | null;
  /** Called for the current value too. */
  onChange: (value: T) => void;
  /** `MenuRadioItem`s. */
  children: ReactNode;
}

/** One choice of several, which closes the menu. */
export function MenuRadioGroup<T extends string>({
  label,
  hideLabel = false,
  scrolls = false,
  ref,
  value,
  onChange,
  children,
}: MenuRadioGroupProps<T>) {
  return (
    <Base.RadioGroup
      ref={ref}
      aria-label={hideLabel ? label : undefined}
      value={value as T}
      onValueChange={(next: T) => onChange(next)}
      className={scrolls ? 'min-h-0 shrink! overflow-y-auto overscroll-contain' : undefined}
    >
      {label && !hideLabel && <Base.GroupLabel className={optionGroup}>{label}</Base.GroupLabel>}
      {children}
    </Base.RadioGroup>
  );
}

export function MenuRadioItem({
  value,
  children,
  description,
  meta,
  ...props
}: Omit<ItemProps, 'icon' | 'wraps'> & { value: string }) {
  return (
    <Base.RadioItem value={value} closeOnClick className={option} {...props}>
      <span className={indicator}>
        <Base.RadioItemIndicator render={<Check />} />
      </span>
      {content({ children, description, meta })}
    </Base.RadioItem>
  );
}

export function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Base.Group>
      <Base.GroupLabel className={optionGroup}>{label}</Base.GroupLabel>
      {children}
    </Base.Group>
  );
}

export function MenuSeparator() {
  return <Base.Separator className="-mx-1 my-1 h-px bg-border" />;
}
