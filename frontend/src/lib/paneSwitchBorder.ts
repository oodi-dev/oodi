/**
 * Registry for the one-shot effect that draws the focus line of the pane you
 * switch to (`pane-switch-border`). The backend only stores the chosen id and
 * passes it through untouched; the geometry + keyframes live here and in
 * `index.css`, and an unknown id falls back to the first entry (which matches
 * the backend's default style).
 *
 * Each style is a copy of the focus line (same box and color) revealed by an
 * animated mask in `index.css`. The static line is hidden while it plays, so it
 * grows from nothing and hands over without a seam.
 *
 * - `wipe` — drawn from right to left (the default).
 * - `sweep` — drawn from left to right with a bright leading edge.
 */
export type PaneBorderStyleId = 'wipe' | 'sweep';

export interface PaneBorderStyle {
  id: PaneBorderStyleId;
  label: string;
  /** CSS class selecting the reveal mask. */
  className: string;
}

export const PANE_BORDER_STYLES: PaneBorderStyle[] = [
  { id: 'wipe', label: 'Wipe', className: 'btm-pane-border--wipe' },
  { id: 'sweep', label: 'Sweep with a bright edge', className: 'btm-pane-border--sweep' },
];

export function findPaneBorderStyle(id: string | null | undefined): PaneBorderStyle {
  return PANE_BORDER_STYLES.find((style) => style.id === id) ?? PANE_BORDER_STYLES[0];
}
