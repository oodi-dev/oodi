import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const TYPE = ['body', 'label', 'supporting', 'large', 'code', ...[1, 2, 3, 4, 5, 6].map((level) => `heading-${level}`)];

// What `theme.css` adds to Tailwind's names.
const merge = extendTailwindMerge<'type' | 'focus-ring'>({
  extend: {
    theme: { spacing: ['control-sm', 'control-md', 'control-lg'], text: ['2xs'] },
    classGroups: {
      type: [{ type: TYPE }],
      duration: [{ duration: ['fast', 'medium', 'layout'] }],
      // Both are a `background-image`.
      'bg-image': [{ veil: ['hover', 'pressed', 'error-hover', 'error-pressed'] }],
      ease: [{ ease: ['standard', 'exit'] }],
      animate: [{ animate: ['turn', 'attention'] }],
      'focus-ring': ['focus-ring', 'focus-ring-inset', 'focus-ring-field'],
    },
    conflictingClassGroups: { type: ['font-size', 'font-weight', 'leading'] },
  },
});

/** Joins class names. Of utilities that set the same thing, the last one wins, so put a caller's `className` last. */
export function cn(...classes: ClassValue[]): string {
  return merge(clsx(classes));
}
