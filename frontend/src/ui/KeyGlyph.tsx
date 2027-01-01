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
    <Icon aria-hidden size="1em" strokeWidth={2.5} className={children === '⌦' ? '-scale-x-100' : undefined} />
  ) : (
    children
  );
}
