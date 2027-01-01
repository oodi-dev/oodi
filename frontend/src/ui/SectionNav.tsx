import { cva } from 'class-variance-authority';
import { ChevronRight } from 'lucide-react';
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { cn } from './cn';
import { moveFocus } from './roving';

const row = cva(
  'flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 rounded-md px-2 text-start type-body text-primary hover:veil-hover active:veil-pressed pointer-coarse:min-h-11',
  {
    variants: {
      size: { sm: 'min-h-control-sm', md: 'min-h-control-md' },
      current: {
        true: 'bg-accent-muted on-selected focus:bg-selection-focus outline-none forced-colors:inset-focus-outline forced-colors:not-focus:outline-dashed',
        false: 'focus-ring-inset',
      },
    },
  },
);

interface SectionNavProps<T extends string> {
  label: string;
  sections: { value: T; label: string; meta?: ReactNode; 'aria-label'?: string }[];
  /** Null on a phone's list, where nothing is open. */
  value: T | null;
  onChange: (value: T) => void;
  /** Shown instead of the section. Arrows move focus without opening it. */
  standalone?: boolean;
  /** Search results replace the current section. */
  searching?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  ref?: RefObject<HTMLElement | null>;
}

/** A vertical section list, beside a panel or on its own. */
export function SectionNav<T extends string>({
  label,
  sections,
  value,
  onChange,
  standalone,
  searching,
  size = 'md',
  className,
  ref,
}: SectionNavProps<T>) {
  const list = useRef<HTMLDivElement>(null);
  const tabStop = sections.find((section) => section.value === value)?.value ?? sections[0]?.value;
  const follow = !standalone && !searching;
  useLayoutEffect(() => {
    const element = list.current;
    if (!follow || !element) return;
    // Also when a resize leaves less room and focus is in the panel.
    const observer = new ResizeObserver(() => {
      // Only move the list. scrollIntoView would move every scrolling ancestor.
      const current = element.querySelector('[aria-current="page"]');
      if (!current) return;
      const list = element.parentElement!;
      const bounds = list.getBoundingClientRect();
      const row = current.getBoundingClientRect();
      if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    });
    observer.observe(element);
    observer.observe(element.parentElement!);
    return () => observer.disconnect();
  }, [follow, value]);
  return (
    <nav
      aria-label={label}
      ref={ref}
      className={cn('overflow-y-auto overscroll-contain p-2', !standalone && 'border-e border-border', className)}
    >
      <div
        ref={list}
        data-tab-strip
        onKeyDown={(event) => {
          const next = moveFocus(event, 'button');
          if (next && follow) onChange(next.dataset.tabValue as T);
        }}
      >
        {sections.map(({ value: id, label, meta, 'aria-label': name }) => {
          const current = !searching && id === value;
          return (
            <button
              key={id}
              type="button"
              aria-label={name}
              data-tab-value={id}
              aria-current={current ? 'page' : undefined}
              tabIndex={standalone || id === tabStop ? 0 : -1}
              className={row({ size, current })}
              onClick={() => onChange(id)}
            >
              {label}
              {standalone ? <ChevronRight aria-hidden className="size-4 shrink-0 text-secondary" /> : meta}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
