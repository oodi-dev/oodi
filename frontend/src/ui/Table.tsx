import { cva, type VariantProps } from 'class-variance-authority';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';
import { CutOff, isText } from './CutOff';

export interface TableProps extends ComponentProps<'table'> {
  /** Lines between the rows. */
  divided?: boolean;
  /** Rounds the rows' ends, where the table has space beside it. */
  rounded?: boolean;
}

/**
 * A table as wide as its container, or as its columns need. It never scrolls by itself: put it in a
 * `ScrollArea`. Name it with `aria-label`, or `aria-labelledby` and its heading.
 */
export function Table({ divided = false, rounded = false, className, ...props }: TableProps) {
  return (
    <table
      className={cn(
        // Sticky cells lose collapsed borders.
        'w-full border-separate border-spacing-0 text-start type-body text-primary',
        // Only its own rows, not those of a table in it.
        divided && '[&>tbody>tr>*]:border-t [&>tbody>tr>*]:border-border',
        rounded && '[&>tbody>tr>*:first-child]:rounded-s-md [&>tbody>tr>*:last-child]:rounded-e-md',
        className,
      )}
      {...props}
    />
  );
}

export interface TableHeaderProps extends ComponentProps<'thead'> {
  /** Stays in view while the `ScrollArea` around the table scrolls. */
  sticky?: boolean;
}

export function TableHeader({ sticky = false, className, ...props }: TableHeaderProps) {
  return <thead className={cn(sticky && 'sticky top-0 z-10 bg-surface', className)} {...props} />;
}

export function TableBody(props: ComponentProps<'tbody'>) {
  return <tbody {...props} />;
}

export interface TableRowProps extends ComponentProps<'tr'> {
  /** `inactive` is the selected row while another part of the screen has the keyboard. */
  selected?: boolean | 'inactive';
  muted?: boolean;
  emphasized?: boolean;
}

/** With `onClick`, it needs the same action for the keyboard: a button in the row, or keys of the screen.
 * Controls in the row stop their own clicks, or those select it too. */
export function TableRow({ selected, muted, emphasized, className, ...props }: TableRowProps) {
  return (
    <tr
      aria-selected={selected === undefined ? undefined : !!selected}
      className={cn(
        // Else presses reach the row above or below.
        'pointer-coarse:has-[button,a,input]:h-11',
        props.onClick && 'cursor-pointer hover:veil-hover active:veil-pressed pointer-coarse:h-11',
        selected === true && 'bg-accent-muted text-primary on-selected',
        selected === 'inactive' && 'veil-hover',
        muted && 'text-secondary',
        emphasized && 'font-medium',
        className,
      )}
      {...props}
    />
  );
}

const cell = cva('px-2 py-1 align-middle', {
  variants: {
    /** How a column gets its width. Give its header and its cells the same. */
    column: {
      /** Shares the width, and wraps. */
      wrap: 'wrap-break-word',
      /** As wide as its content, on one line. */
      fit: 'w-px whitespace-nowrap',
      /** Shares the width, and cuts text off. The table stops shrinking when it gets to 6rem. */
      truncate: 'max-w-0 min-w-24 whitespace-nowrap',
    },
    /** `end` is for numbers. */
    align: { start: 'text-start', end: 'text-end tabular-nums' },
  },
  defaultVariants: { column: 'wrap', align: 'start' },
});
type Cell = VariantProps<typeof cell> & {
  /** Reserve this many digits for values that update in place. */
  digits?: number;
};

/** Text in a `truncate` column. Other content cuts itself off, as `Text` with `lines` does. */
const contentOf = (children: ReactNode, column: Cell['column']) =>
  column === 'truncate' && isText(children) ? (
    <CutOff as="div" className="truncate">
      {children}
    </CutOff>
  ) : (
    children
  );

export interface TableHeadProps extends Omit<ComponentProps<'th'>, 'align'>, Cell {
  /** Makes the name a button that sorts by this column. */
  onSort?: () => void;
  /** Full action name when the column heading is abbreviated. */
  sortLabel?: string;
  /** The order, if the table is sorted by this column. */
  sorted?: 'ascending' | 'descending';
}

/** A column's name. */
export function TableHead({
  column,
  align,
  digits,
  onSort,
  sortLabel,
  sorted,
  className,
  children,
  ...props
}: TableHeadProps) {
  const Arrow = sorted === 'ascending' ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={sorted}
      className={cn(
        cell({ column, align }),
        digits && 'box-content',
        'type-supporting font-medium text-secondary',
        sorted && 'text-primary',
        className,
      )}
      {...props}
      style={digits ? { minWidth: `${digits}ch`, ...props.style } : props.style}
    >
      {onSort ? (
        <button
          type="button"
          aria-label={sortLabel}
          aria-description="Sorts the table"
          onClick={onSort}
          className="focus-ring touch-target relative inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm hover:text-primary"
        >
          <span className="truncate">{children}</span>
          {sorted && <Arrow aria-hidden className="size-3 shrink-0" />}
        </button>
      ) : (
        contentOf(children, column)
      )}
    </th>
  );
}

export interface TableCellProps extends Omit<ComponentProps<'td'>, 'align'>, Cell {
  /** Names the row, for screen readers. */
  header?: boolean;
}

export function TableCell({ column, align, digits, header = false, className, children, ...props }: TableCellProps) {
  // They differ only in their `ref`'s type.
  const Element = (header ? 'th' : 'td') as 'td';
  return (
    <Element
      {...(header && { scope: 'row' })}
      className={cn(cell({ column, align }), digits && 'box-content', header && 'font-normal', className)}
      {...props}
      style={digits ? { minWidth: `${digits}ch`, ...props.style } : props.style}
    >
      {contentOf(children, column)}
    </Element>
  );
}
