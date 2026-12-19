import type { CSSProperties } from 'react';

/**
 * One-shot pane-switch draw: a copy of the focus line revealed by the style's
 * mask (see lib/paneSwitchBorder.ts). Remount to replay.
 */
export function PaneBorderDraw({
  className,
  color,
  edge,
  seconds,
}: {
  className: string;
  color: string;
  edge: string;
  seconds: number;
}) {
  return (
    <div
      aria-hidden
      className={`btm-pane-border ${className}`}
      style={
        {
          '--btm-border-speed': `${seconds}s`,
          '--btm-border-color': color,
          '--btm-border-edge': edge,
        } as CSSProperties
      }
    />
  );
}
