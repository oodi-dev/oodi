// Adapted from shadcn/ui's collapsible. See third-party/shadcn-ui/NOTICE.
import { Collapsible as Base } from '@base-ui/react/collapsible';
import { ChevronRight } from 'lucide-react';
import { useCallback, useRef, type ReactNode, type Ref } from 'react';
import { cn } from './cn';

export interface CollapsibleProps {
  /** The button's content, without controls of its own. */
  label: ReactNode;
  /** Controls beside the trigger, also available when closed. */
  actions?: ReactNode;
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

export function Collapsible({ label, actions, children, disabled, className, ...props }: CollapsibleProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  // An action inside the panel can close it while it still has keyboard focus.
  const panel = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    return () => {
      if (node.contains(node.ownerDocument.activeElement)) trigger.current?.focus();
    };
  }, []);
  return (
    <Base.Root
      {...props}
      className={cn('min-w-0', actions && 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1', className)}
    >
      <Base.Trigger
        ref={trigger}
        aria-disabled={disabled || undefined}
        onClick={(event) => {
          if (disabled) event.preventBaseUIHandler();
        }}
        className={cn(
          'group/disclosure flex min-h-control-sm w-full items-center gap-1 rounded-md text-start type-label text-primary focus-ring-inset pointer-coarse:min-h-11',
          disabled ? 'opacity-50' : 'cursor-pointer hover:veil-hover active:veil-pressed',
        )}
      >
        <ChevronRight aria-hidden className="size-4 shrink-0 group-aria-expanded/disclosure:rotate-90" />
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </Base.Trigger>
      {actions && <div className="flex items-center gap-1">{actions}</div>}
      <Base.Panel ref={panel} className={actions ? 'col-span-full min-w-0' : undefined}>
        {children}
      </Base.Panel>
    </Base.Root>
  );
}
