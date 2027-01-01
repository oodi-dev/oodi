/** Classes that the popups share. */

/** A popup's panel. */
export const surface =
  'rounded-lg bg-popover font-sans type-body text-start text-primary shadow-lg outline-none forced-colors:border ' +
  'transition-opacity duration-fast data-ending-style:opacity-0 data-starting-style:opacity-0';

/** One choice in a menu or selector. `data-highlighted` is the keyboard's place, and follows the pointer. */
export const option =
  'flex min-h-control-sm cursor-default items-center gap-2 rounded-md px-2 py-1 type-body text-primary outline-none ' +
  'select-none data-disabled:opacity-50 data-highlighted:not-data-disabled:bg-selection-focus data-highlighted:on-selected ' +
  'data-disabled:data-highlighted:inset-focus-outline forced-colors:data-highlighted:inset-focus-outline pointer-coarse:min-h-11 ' +
  "[&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

/** The name of a group of choices. */
export const optionGroup = 'px-2 pt-2 pb-1 type-supporting text-secondary';

/** The panel of a tooltip or info tip. */
export const tip = `${surface} max-h-(--available-height) max-w-xs overflow-y-auto overscroll-contain rounded-md px-2 py-1 type-supporting wrap-anywhere shadow-md`;
