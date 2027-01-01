import {
  ArrowBigUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowRightToLine,
  ArrowUp,
  ChevronUp,
  Command,
  CornerDownLeft,
  Delete,
  Option,
  type LucideIcon,
} from 'lucide-react';
import { cn } from './cn';

const symbols: Record<string, LucideIcon> = {
  '⇧': ArrowBigUp,
  '⌥': Option,
  '⌃': ChevronUp,
  '⌘': Command,
  '↵': CornerDownLeft,
  '⏎': CornerDownLeft,
  '⇥': ArrowRightToLine,
  '⌫': Delete,
  '⌦': Delete,
  '←': ArrowLeft,
  '→': ArrowRight,
  '↑': ArrowUp,
  '↓': ArrowDown,
};

export function KeyGlyph({ children }: { children: string }) {
  const Icon = symbols[children];
  return Icon ? (
    <Icon aria-hidden strokeWidth={2.5} className={cn('size-[1em]', children === '⌦' && '-scale-x-100')} />
  ) : (
    children
  );
}
