// Adapted from shadcn/ui's select; see third-party/shadcn-ui/NOTICE.
import { Select as Base } from '@base-ui/react/select';
import { Check, ChevronsUpDown, Search } from 'lucide-react';
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { cn } from './cn';
import { control, Field, type FieldProps } from './Field';
import { isComposing } from './keys';
import { POPUP } from './layers';
import { usePopup, type OpenState, type Placement } from './popup';
import { Spinner } from './Spinner';
import { option, optionGroup } from './surface';
import { Tooltip } from './Tooltip';

export interface SelectorOption<T extends string = string> {
  value: T;
  /** Also what typing finds. */
  label: string;
  description?: string;
  icon?: ReactNode;
  /** Shown instead of the label, in the list and the field. */
  content?: ReactNode;
  disabled?: boolean;
}

export interface SelectorGroup<T extends string = string> {
  title: string;
  options: readonly SelectorOption<T>[];
}

export interface SelectorProps<T extends string> extends FieldProps, OpenState, Pick<Placement, 'side' | 'align'> {
  options: readonly (SelectorOption<T> | SelectorGroup<T>)[];
  value: T | null | undefined;
  /** Called for the current value too, which sets a default that was only shown. */
  onChange: (value: T) => void;
  /** Takes initial focus when its Dialog opens. */
  autoFocus?: boolean;
  placeholder?: string;
  /** Filters the options, for long lists. A change waits until the field is closed and left, as it replaces the field. */
  search?: boolean | string;
  /** Without options. */
  emptyText?: string;
  size?: 'sm' | 'md' | 'lg';
  /** `button` is for toolbars, and looks like a secondary button. */
  variant?: 'field' | 'button';
  disabled?: boolean;
  /** Why it is disabled, as its tooltip. */
  disabledReason?: string;
  /** The options are being fetched. It doesn't open. */
  loading?: boolean;
}

const isGroup = <T extends string>(entry: SelectorOption<T> | SelectorGroup<T>): entry is SelectorGroup<T> =>
  'options' in entry;

/** The popup with a search is a dialog, but in a sheet that is the one around it. */
const asPlainElement = ({
  role,
  'aria-label': label,
  'aria-labelledby': labelledBy,
  ...props
}: ComponentProps<'div'>) => <div {...props} />;

/** One choice of several. Opens as a sheet on phones. */
export function Selector<T extends string>({
  options,
  value,
  onChange,
  autoFocus,
  placeholder = 'Choose…',
  search = false,
  emptyText = 'No options',
  size = 'md',
  variant = 'field',
  disabled = false,
  disabledReason,
  loading = false,
  side = 'bottom',
  align = 'start',
  open,
  onOpenChange,
  ...field
}: SelectorProps<T>) {
  const inactive = disabled || loading;
  const reason = disabled ? disabledReason : undefined;
  const popup = usePopup({ open, onOpenChange, label: field.label, sheet: true, inactive });
  const [query, setQuery] = useState('');
  // Held from the first focus or opening until the focus is elsewhere, so an answer with many options doesn't drop it.
  const [held, setHeld] = useState(false);
  const [filters, setFilters] = useState(!!search);
  if (popup.open && !held) setHeld(true);
  if (!held && !popup.open && filters !== !!search) setFilters(!!search);
  // After a press outside its popup, the focus is on another control beside it, and no blur follows. Until it is back,
  // it is in the popup or nowhere.
  const { open: isOpen, trigger: element } = popup;
  useEffect(() => {
    if (!held || isOpen) return;
    const release = () => {
      const active = document.activeElement;
      // Its dialog may be going away.
      const own = element.current;
      if (!own || !active || active === document.body || active === own) return;
      if (active.closest(`[${POPUP}]`) === own.closest(`[${POPUP}]`)) setHeld(false);
    };
    release();
    document.addEventListener('focusin', release);
    return () => document.removeEventListener('focusin', release);
  }, [held, isOpen, element]);
  const all = options.flatMap((entry) => (isGroup(entry) ? entry.options : [entry]));
  const current = all.find((entry) => entry.value === value);

  const trigger = (
    <Base.Trigger
      ref={popup.trigger}
      data-autofocus={autoFocus || undefined}
      aria-disabled={inactive || undefined}
      aria-busy={loading || undefined}
      onFocus={() => setHeld(true)}
      // It stays the active element while another browser window has the focus.
      onBlur={(event) => !popup.open && event.currentTarget !== document.activeElement && setHeld(false)}
      onKeyDown={(event) => {
        // An input method's key, such as the Enter that ends a conversion.
        if (isComposing(event.nativeEvent)) return event.preventBaseUIHandler();
        // The list shows a frame before it has the keyboard. Letters already highlight, but Enter would only close it.
        const list = event.currentTarget.getAttribute('aria-controls');
        const highlighted =
          popup.open && event.key === 'Enter' && list
            ? document.getElementById(list)?.querySelector<HTMLElement>('[data-highlighted]')
            : null;
        if (highlighted) {
          event.preventBaseUIHandler();
          event.preventDefault();
          return highlighted.click();
        }
        // Typing opens it and filters, also until the search field has the focus. Base UI would pick a match.
        if (!filters || inactive || event.key.length !== 1 || (event.key === ' ' && !query)) return;
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        event.preventBaseUIHandler();
        event.preventDefault();
        setQuery((query) => query + event.key);
        popup.change(true);
      }}
      className={cn(
        control({ size, disabled }),
        'focus-ring touch-target relative type-body select-none not-aria-disabled:cursor-pointer',
        // As high as the text fields beside it.
        size !== 'sm' && 'pointer-coarse:min-h-11',
        variant === 'button' && 'border-transparent bg-neutral type-label on-neutral',
      )}
    >
      <Base.Value className="flex min-w-0 flex-1 items-center gap-1.5 text-start">
        {() => (current ? <Label {...current} /> : <span className="truncate text-secondary">{placeholder}</span>)}
      </Base.Value>
      {loading ? (
        <Spinner size="sm" label="Loading" />
      ) : (
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-secondary" />
      )}
    </Base.Trigger>
  );

  const item = (entry: SelectorOption<T>) => (
    <Base.Item key={entry.value} value={entry.value} label={entry.label} disabled={entry.disabled} className={option}>
      <span className="flex size-4 shrink-0 items-center">
        <Base.ItemIndicator render={<Check />} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <Base.ItemText className="flex min-w-0 items-center gap-1.5">
          <Label {...entry} />
        </Base.ItemText>
        {entry.description && <span className="type-supporting wrap-anywhere text-secondary">{entry.description}</span>}
      </span>
    </Base.Item>
  );
  const items = options.map((entry) =>
    isGroup(entry) ? (
      <Base.Group key={entry.title}>
        <Base.GroupLabel className={optionGroup}>{entry.title}</Base.GroupLabel>
        {entry.options.map(item)}
      </Base.Group>
    ) : (
      item(entry)
    ),
  );
  const empty = <div className="px-2 py-1.5 type-body text-secondary">{all.length ? 'Nothing found' : emptyText}</div>;

  const root = (
    <Base.Root<T>
      open={popup.open}
      onOpenChange={popup.change}
      onOpenChangeComplete={popup.complete}
      value={value ?? null}
      // Typing on the closed field picks too.
      onValueChange={(next) => next !== null && !inactive && onChange(next)}
      modal={false}
      // As with a native control, a disabled one isn't.
      required={field.required && !disabled}
    >
      <Tooltip content={reason} isLabel>
        {trigger}
      </Tooltip>
      <Base.Portal {...popup.portal}>
        <Base.Positioner {...popup.positioner} side={side} align={align} alignItemWithTrigger={false}>
          <Base.Popup
            // Without a search, only the list has a role.
            aria-label={filters ? field.label : undefined}
            render={filters && popup.sheet ? asPlainElement : undefined}
            className={cn(
              popup.panel,
              'flex min-w-(--anchor-width) flex-col overflow-hidden',
              filters && popup.sheet && 'h-dvh',
            )}
          >
            {filters && (
              <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 text-secondary forced-colors:field-focus:inset-focus-outline">
                <Search aria-hidden className="size-4 shrink-0" />
                <Base.Input
                  aria-label={typeof search === 'string' ? search : `Search ${field.label}`}
                  placeholder={typeof search === 'string' ? search : 'Search'}
                  // Base UI would pick with the Enter that ends a conversion.
                  onKeyDown={(event) => isComposing(event.nativeEvent) && event.preventBaseUIHandler()}
                  className="min-h-control-lg min-w-0 flex-1 bg-transparent type-body text-primary outline-none placeholder:text-secondary pointer-coarse:min-h-11"
                />
              </div>
            )}
            {filters && <Base.Empty>{empty}</Base.Empty>}
            <Base.List
              aria-label={field.label}
              className="min-h-0 overflow-y-auto overscroll-contain p-1 outline-none empty:p-0"
            >
              {all.length || filters ? items : empty}
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
  return (
    <Field {...field} reason={reason}>
      {filters ? (
        <Base.FilterProvider autoHighlight value={query} onValueChange={setQuery}>
          {root}
        </Base.FilterProvider>
      ) : (
        root
      )}
    </Field>
  );
}

function Label({ icon, label, content }: Pick<SelectorOption, 'icon' | 'label' | 'content'>) {
  return (
    <>
      {icon}
      {content ?? <span className="truncate">{label}</span>}
    </>
  );
}
