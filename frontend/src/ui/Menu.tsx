// Adapted from shadcn/ui's dropdown-menu and context-menu; see third-party/shadcn-ui/NOTICE.
import { ContextMenu as BaseContextMenu } from '@base-ui/react/context-menu';
import { Menu as Base } from '@base-ui/react/menu';
import { Check } from 'lucide-react';
import type { ComponentProps, ReactElement, ReactNode } from 'react';
import { cn } from './cn';
import { invokerIn } from './layers';
import { usePopup, type OpenState, type Placement } from './popup';
import { option, optionGroup } from './surface';

/** Whether a trigger's button is loading or disabled, which ignores clicks only. */
export const isInactive = (trigger: ReactElement) => {
  const { disabled, loading } = trigger.props as { disabled?: boolean; loading?: boolean };
  return !!(disabled || loading);
};

export interface MenuProps extends Placement, OpenState {
  /** Names the menu, and titles its sheet on phones. Usually the trigger's label. */
  label: string;
  /** The button that opens it. */
  trigger: ReactElement;
  /** Above the items: what the menu is about, such as an account. No controls. */
  header?: ReactNode;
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
  children,
  sheet = false,
  side = 'bottom',
  align = 'start',
  className,
  ...state
}: MenuProps) {
  const popup = usePopup({ ...state, label, sheet: sheet ? 'always' : true, inactive: isInactive(trigger) });
  return (
    <Base.Root open={popup.open} onOpenChange={popup.change} modal={false}>
      <Base.Trigger ref={popup.trigger} render={trigger} />
      <Base.Portal {...popup.portal}>
        <Base.Positioner {...popup.positioner} side={side} align={align}>
          <Panel {...{ popup, label, header, className }}>{children}</Panel>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

function Panel({
  popup,
  label,
  header,
  className,
  children,
}: Pick<MenuProps, 'label' | 'header' | 'className' | 'children'> & {
  popup: Pick<ReturnType<typeof usePopup>, 'panel' | 'sheet'>;
}) {
  return (
    <Base.Popup aria-label={label} className={cn(popup.panel, 'min-w-40 p-1', !popup.sheet && className)}>
      {header != null && (
        <div role="presentation" className="mb-1 border-b border-border px-2 pt-1 pb-2">
          {header}
        </div>
      )}
      {children}
    </Base.Popup>
  );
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
}

const content = ({ icon, children, description, meta }: Content) => (
  <>
    {icon}
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate">{children}</span>
      {description != null && <span className="type-supporting text-secondary">{description}</span>}
    </span>
    {meta != null && <span className="flex shrink-0 items-center gap-1 text-secondary">{meta}</span>}
  </>
);

type ItemProps = Omit<ComponentProps<'div'>, 'children' | 'className' | 'style'> & Content & { disabled?: boolean };

export interface MenuItemProps extends ItemProps {
  destructive?: boolean;
}

export function MenuItem({ icon, children, description, meta, destructive = false, ...props }: MenuItemProps) {
  return (
    <Base.Item className={cn(option, destructive && 'text-error')} {...props}>
      {content({ icon, children, description, meta })}
    </Base.Item>
  );
}

const indicator = 'flex size-4 shrink-0 items-center';

export interface MenuCheckboxItemProps extends Omit<ItemProps, 'onChange' | 'icon'> {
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
  value: T | null;
  /** Called for the current value too. */
  onChange: (value: T) => void;
  /** `MenuRadioItem`s. */
  children: ReactNode;
}

/** One choice of several, which closes the menu. */
export function MenuRadioGroup<T extends string>({ label, value, onChange, children }: MenuRadioGroupProps<T>) {
  return (
    <Base.RadioGroup value={value as T} onValueChange={(next: T) => onChange(next)}>
      {label && <Base.GroupLabel className={optionGroup}>{label}</Base.GroupLabel>}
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
}: Omit<ItemProps, 'icon'> & { value: string }) {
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
