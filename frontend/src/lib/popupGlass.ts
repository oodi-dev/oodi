/** Floating popups: `popup-opacity`, blurred by `popup-blur` (`useModalBackdrop`). */
export const POPUP_GLASS = {
  backgroundColor: 'color-mix(in srgb, var(--color-background-popover) var(--btm-popup-opacity, 85%), transparent)',
  WebkitBackdropFilter: 'blur(var(--btm-popup-blur, 2px))',
  backdropFilter: 'blur(var(--btm-popup-blur, 2px))',
} as const;

/**
 * Neovim's 'winblend' and 'pumblend' (0–100), blurred the same way. Text on it stays opaque,
 * and code blocks in it blend as much (`BLENDED_BODY`).
 */
export const blendGlass = (blend: number) => ({
  '--btm-blend-alpha': `${100 - blend}%`,
  backgroundColor: `color-mix(in srgb, var(--color-background-popover) ${100 - blend}%, transparent)`,
  WebkitBackdropFilter: 'blur(var(--btm-popup-blur, 2px))',
  backdropFilter: 'blur(var(--btm-popup-blur, 2px))',
});

export const BLENDED_BODY = {
  backgroundColor: 'color-mix(in srgb, var(--color-background-body) var(--btm-blend-alpha, 100%), transparent)',
};
