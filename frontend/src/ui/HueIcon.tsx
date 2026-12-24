import type { ReactNode } from 'react';
import { cn } from './cn';

const HUES = {
  blue: 'text-blue-vivid',
  orange: 'text-orange-vivid',
  purple: 'text-purple-vivid',
  teal: 'text-teal-vivid',
};
export type Hue = keyof typeof HUES;

export interface HueIconProps {
  /** Names a category, never a state: those are gray (`StateDot`). */
  hue: Hue;
  size?: 'sm' | 'md';
  /** What it stands for, where no text beside it says so. */
  label?: string;
  children: ReactNode;
  className?: string;
}

/** An icon in its category's color, such as a task's stage. */
export function HueIcon({ hue, size = 'md', label, children, className }: HueIconProps) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('flex shrink-0', size === 'sm' ? '[&_svg]:size-3' : '[&_svg]:size-4', HUES[hue], className)}
    >
      {children}
    </span>
  );
}
