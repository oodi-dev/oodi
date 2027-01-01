import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { blendGlass, POPUP_GLASS } from '../lib/popupGlass';
import { cn } from './cn';

export const cardFrame = 'min-w-0 rounded-lg border border-border type-body';

const card = cva([cardFrame, 'text-primary'], {
  variants: {
    /** `none` groups content in a page. The others are for one over other content, such as a terminal. */
    elevation: { none: 'bg-surface', md: 'bg-popover shadow-md', lg: 'bg-popover shadow-lg' },
    /** What is in it has the keyboard, among others that don't. */
    focused: { true: 'border-accent' },
  },
  defaultVariants: { elevation: 'none' },
});

type Choice =
  | {
      /** Makes the card a button, beside the controls in it. */
      onClick: () => void;
      /** Its accessible name. */
      label: string;
      selected?: boolean;
      /** Whether another card is selected. Given, this fading marks the selection, with a border only in forced colors. */
      dimmed?: boolean;
    }
  | { onClick?: never; label?: never; selected?: never; dimmed?: never };

export type CardProps = Omit<ComponentProps<'div'>, 'onClick'> &
  VariantProps<typeof card> &
  Choice & {
    /**
     * Lets what is below show through, as `popup-opacity` and `popup-blur` say. For the editor's popups.
     * A number is how much, in percent, as Neovim's 'winblend' has it.
     */
    glass?: boolean | number;
  };

/**
 * A bordered panel. It has no padding: add `p-3`, or `px-3` around a divided `List`. Don't clip one with
 * `onClick`, as its focus ring is outside: clip its content instead. Nor put its controls in something with
 * a stacking context of its own (`z-*`, `opacity-*`, a transform), as they would end up below its button.
 */
export function Card({
  elevation,
  focused,
  glass = false,
  onClick,
  label,
  selected = false,
  dimmed,
  className,
  style: given,
  children,
  ...props
}: CardProps) {
  const look = card({ elevation, focused });
  const style = glass ? { ...(glass === true ? POPUP_GLASS : blendGlass(glass)), ...given } : given;
  if (!onClick)
    return (
      <div className={cn(look, className)} style={style} {...props}>
        {children}
      </div>
    );
  return (
    <div
      className={cn(look, 'lift-controls relative isolate hover:veil-hover active:veil-pressed', className)}
      style={style}
      // A veil, as `opacity` would put the controls below the button.
      data-pane-tinted={dimmed || undefined}
      {...props}
    >
      {children}
      {/* Over the content, so any press is on it, except on the controls that `lift-controls` puts above. */}
      <button
        type="button"
        aria-label={label}
        aria-current={selected || undefined}
        onClick={() => onClick()}
        className={cn(
          'focus-ring absolute -inset-px z-10 cursor-pointer rounded-lg',
          selected &&
            (dimmed === undefined
              ? 'border-2 border-accent-bg'
              : // The fade alone is too faint there.
                'forced-colors:border-2 forced-colors:border-[Highlight]'),
        )}
      />
    </div>
  );
}
