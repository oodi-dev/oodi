import { useState, type ComponentProps } from 'react';
import type { ClientConfig, SessionState } from '../state/types';
import { activeLineColor } from '../ui/tokens';
import { chromePalette } from '../lib/chrome-colors';
import { withAlpha } from '../ui/color';
import { STARTUP_THEME } from '../state/startupTheme';
import { useStore } from '../state/store';
import { computeRectsAndDividers } from '../state/layout';
import { MirrorPane } from './MirrorPane';

// Thumbnails use each split's stored ratio (no live drag).
const EMPTY_RATIOS: Map<string, number> = new Map();

interface Props {
  window: SessionState['windows'][number];
  visible: boolean;
  /** Keep mirrors mounted (suspended) while hidden; defaults to `visible`. */
  isMounted?: boolean;
  c: ReturnType<typeof chromePalette>;
  terminalConfig?: ClientConfig | null;
  activePaneId?: string | null;
  /** How the active pane stands out: the active line's gray border, or dimming the others. */
  activeIndicator?: 'border' | 'dim';
  hoveredPaneId?: string | null;
  onHoveredPaneChange?: (paneId: string | null) => void;
  onSelectPane?: (paneId: string) => void;
  animations?: boolean;
}

// Keep an existing socket warm, but don't attach to a new pane while the grid is hidden.
function ThumbnailMirror(props: ComponentProps<typeof MirrorPane>) {
  const [visited, setVisited] = useState(props.visible);
  if (props.visible && !visited) setVisited(true);
  return visited ? <MirrorPane {...props} /> : null;
}

/** Live, read-only preview of a window's split layout. */
export function WindowThumbnail({
  window: win,
  visible,
  isMounted = visible,
  c,
  terminalConfig,
  activePaneId = null,
  activeIndicator = 'border',
  hoveredPaneId = null,
  onHoveredPaneChange,
  onSelectPane,
  animations = true,
}: Props) {
  const { rects, dividers } = computeRectsAndDividers(
    win.layout,
    { top: 0, left: 0, width: 100, height: 100 },
    EMPTY_RATIOS,
  );
  const interactive = onSelectPane !== undefined;
  const activeLine = activeLineColor(useStore((s) => s.config?.theme) ?? STARTUP_THEME);

  return (
    <>
      {rects.map((r) => {
        const isActive = r.paneId === activePaneId && activeIndicator === 'border';
        const isDimmed = activeIndicator === 'dim' && activePaneId !== null && r.paneId !== activePaneId;
        // The active pane keeps its frame on hover.
        const isHovered = r.paneId === hoveredPaneId && !isActive;
        return (
          <div
            key={r.paneId}
            onMouseEnter={onHoveredPaneChange ? () => onHoveredPaneChange(r.paneId) : undefined}
            onMouseLeave={onHoveredPaneChange ? () => onHoveredPaneChange(null) : undefined}
            onMouseDown={interactive ? (event) => event.preventDefault() : undefined}
            onClick={onSelectPane ? () => onSelectPane(r.paneId) : undefined}
            style={{
              position: 'absolute',
              top: `${r.top}%`,
              left: `${r.left}%`,
              width: `${r.width}%`,
              height: `${r.height}%`,
              // Gap and padding shrink with the slot, so narrow splits keep a preview.
              containerType: 'size',
              cursor: interactive ? 'pointer' : undefined,
            }}
          >
            <div
              data-thumbnail-pane=""
              data-thumbnail-active={isActive ? '' : undefined}
              data-dimmed={isDimmed || undefined}
              data-animated={animations || undefined}
              data-hovered={isHovered || undefined}
              style={{
                border: `${isActive || isHovered ? 1.5 : 1}px solid ${
                  isHovered ? c.warn : isActive ? activeLine : c.borderDim
                }`,
                ...(isHovered && {
                  '--thumbnail-edge': withAlpha(c.warn, 0.22),
                  '--thumbnail-glow': withAlpha(c.warn, 0.14),
                }),
                background: isHovered ? withAlpha(c.warn, 0.07) : withAlpha(c.bodyBg, 0.6),
              }}
            >
              <div style={{ position: 'relative', width: '100%', height: '100%' }}>
                {isMounted && <ThumbnailMirror paneId={r.paneId} config={terminalConfig} visible={visible} />}
              </div>
            </div>
          </div>
        );
      })}
      {dividers.map((d) => (
        <div
          key={d.id}
          className={d.orientation === 'vertical' ? 'w-px' : 'h-px'}
          style={
            d.orientation === 'vertical'
              ? {
                  position: 'absolute',
                  top: `${d.crossStart}%`,
                  left: `${d.position}%`,
                  transform: 'translateX(-50%)',
                  height: `${d.crossSize}%`,
                  background: 'transparent',
                  pointerEvents: 'none',
                }
              : {
                  position: 'absolute',
                  top: `${d.position}%`,
                  left: `${d.crossStart}%`,
                  transform: 'translateY(-50%)',
                  width: `${d.crossSize}%`,
                  background: 'transparent',
                  pointerEvents: 'none',
                }
          }
        />
      ))}
    </>
  );
}
