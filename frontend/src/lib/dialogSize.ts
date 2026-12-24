/**
 * Fixed dialog size classes, so no dialog fills a desktop viewport:
 * S for prompts, M for small forms and info, L for lists and settings,
 * XL for the file browser, process viewer, and popups.
 */
export type DialogSize = 'S' | 'M' | 'L' | 'XL';

export const DIALOG_WIDTHS: Record<DialogSize, string> = {
  S: '420px',
  M: '640px',
  L: '960px',
  XL: 'min(1440px, 94vw)',
};

/** Heights of dialogs whose content changes (tabs, lists), so it never resizes them. */
export const DIALOG_HEIGHTS: Record<DialogSize, string> = {
  S: 'min(320px, 88dvh)',
  M: 'min(560px, 88dvh)',
  L: 'min(720px, 88dvh)',
  XL: '88dvh',
};

export const DIALOG_MAX_HEIGHT = '88dvh';

/** Astryx `Dialog` props for a size class. */
export const dialogSize = (size: DialogSize) => ({ width: DIALOG_WIDTHS[size], maxHeight: DIALOG_MAX_HEIGHT });
