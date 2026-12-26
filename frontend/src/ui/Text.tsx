import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from './cn';
import { CutOff } from './CutOff';

const COLORS = {
  primary: 'text-primary',
  blue: 'text-blue-vivid',
  cyan: 'text-cyan-vivid',
  green: 'text-green-vivid',
  red: 'text-red-vivid',
  purple: 'text-purple-vivid',
  yellow: 'text-yellow-vivid',
  secondary: 'text-secondary',
  accent: 'text-accent',
  warning: 'text-warning',
  error: 'text-error',
  /** On a fill with its own ink, such as an accent row. */
  inherit: '',
};
const LINES = { 1: 'block min-w-0 truncate', 2: 'line-clamp-2', 3: 'line-clamp-3' };

const text = cva('', {
  variants: {
    variant: {
      body: 'type-body',
      label: 'type-label',
      supporting: 'type-supporting',
      compact: 'type-supporting leading-tight',
      large: 'type-large',
      code: 'type-code',
      /** Part of another text, in its size and weight. */
      inherit: '',
    },
    color: COLORS,
    weight: { normal: 'font-normal', medium: 'font-medium', semibold: 'font-semibold', bold: 'font-bold' },
    lines: LINES,
    mono: { true: 'btm-mono' },
    strike: { true: 'line-through' },
    underline: { true: 'underline' },
    sans: { true: 'btm-sans' },
    tabular: { true: 'tabular-nums' },
  },
});

export interface TextProps extends Omit<ComponentProps<'span'>, 'color'>, VariantProps<typeof text> {
  as?: 'span' | 'p' | 'div' | 'pre' | 'bdi';
}

/**
 * Text in one of the roles. `supporting` is secondary unless `color` says
 * otherwise. `lines` cuts it off after that many, and hovering then
 * shows it in full. `mono` is for identifiers
 * (branches, paths, sessions), and `code` for code itself.
 */
export function Text({
  as = 'span',
  variant = 'body',
  color = variant === 'supporting' ? 'secondary' : variant === 'inherit' ? 'inherit' : 'primary',
  weight,
  lines,
  mono,
  tabular,
  strike,
  underline,
  sans,
  className,
  ...props
}: TextProps) {
  // They differ only in their `ref`'s type.
  const Element = lines ? CutOff : (as as 'span');
  return (
    <Element
      {...(lines && { as })}
      className={cn(text({ variant, color, weight, lines, mono, tabular, strike, underline, sans }), className)}
      {...props}
    />
  );
}

const heading = cva('', {
  variants: {
    size: {
      1: 'type-heading-1',
      2: 'type-heading-2',
      3: 'type-heading-3',
      4: 'type-heading-4',
      5: 'type-heading-5',
      6: 'type-heading-6',
    },
    color: COLORS,
    lines: LINES,
    // Not `btm-mono`, which has a weight.
    mono: { true: 'font-mono tabular-nums' },
  },
});

export interface HeadingProps extends Omit<ComponentProps<'h2'>, 'color'>, VariantProps<typeof heading> {
  /** Its place in the page's outline, and its size unless `size` differs. */
  level: 1 | 2 | 3 | 4 | 5 | 6;
}

export function Heading({ level, size = level, color = 'primary', lines, mono, className, ...props }: HeadingProps) {
  const Element = `h${level}` as const;
  return <Element className={cn(heading({ size, color, lines, mono }), className)} {...props} />;
}
