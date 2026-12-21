import type { LayoutRect } from '../state/types';
import type { PaneSnapshot, Theme } from '../generated/protocol';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { AGENT_SHAPE } from '../lib/agentGroups';
import { shapeDot, type StateShape } from '../lib/stateShapes';

const WIDTH = 108;
const HEIGHT = 81;

/** A pane's unread notification color, else its agent's state shape. */
function paneDot(pane: PaneSnapshot, theme: Theme): { color: string } | { shape: StateShape; state: string } | null {
  const state = pane.agent_status.state;
  if (pane.unread?.neutral && state !== 'blocked') return { color: theme.green };
  const level = pane.unread?.level;
  if (level === 'error') return { color: theme.red };
  if (level === 'attention') return { color: theme.yellow };
  if (level === 'success') return { color: theme.green };
  if (level === 'info') return { color: theme.blue };
  if (state === 'blocked' || state === 'working' || state === 'waiting' || state === 'done')
    return { shape: AGENT_SHAPE[state], state };
  return null;
}

/** Phones show one pane at a time; this map of the window's layout selects another with a tap. */
export function PaneMinimap({
  rects,
  panes,
  activePaneId,
  numbers,
  theme,
  onSelect,
  placement = 'corner',
}: {
  rects: LayoutRect[];
  panes: PaneSnapshot[];
  activePaneId: string | null;
  numbers: Map<string, number>;
  theme: Theme;
  onSelect: (paneId: string) => void;
  /** Over the pane's corner, filling PhoneDock's slot, or beside a chat's composer. */
  placement?: 'corner' | 'dock' | 'composer';
}) {
  const docked = placement === 'dock';
  const byId = new Map(panes.map((pane) => [pane.id, pane]));
  return (
    <nav
      aria-label="Panes"
      data-pane-minimap={placement}
      className="btm-toolbar-glass btm-mono"
      // Keep the keyboard open: a tap here mustn't take focus from the terminal.
      onMouseDown={(event) => event.preventDefault()}
      style={{
        ...(docked
          ? // As tall as the buttons beside it.
            { position: 'relative', height: '100%' }
          : placement === 'composer'
            ? { position: 'relative', flexShrink: 0, alignSelf: 'end' }
            : {
                position: 'absolute',
                right: 10,
                bottom: 10,
                // Above the pane-covering surfaces, like the pane numbers.
                zIndex: 36,
              }),
        ...(docked ? { width: '100%' } : { width: WIDTH, height: HEIGHT }),
        padding: 4,
        borderRadius: 'var(--radius-element)',
        border: `1px solid ${theme.selectionBackground}`,
        boxShadow: '0 2px 8px rgb(0 0 0 / 0.35)',
      }}
    >
      <div style={{ position: 'relative', width: '100%', height: '100%' }}>
        {rects.map((rect) => {
          const pane = byId.get(rect.paneId);
          if (!pane) return null;
          const active = rect.paneId === activePaneId;
          const dot = paneDot(pane, theme);
          const n = numbers.get(rect.paneId) ?? 0;
          const fill = active ? theme.cursor : `color-mix(in srgb, ${theme.foreground} 18%, ${theme.background})`;
          const ink = active ? theme.background : theme.foreground;
          return (
            <button
              key={rect.paneId}
              type="button"
              aria-label={`Pane ${n}${pane.title ? `: ${pane.title}` : ''}${dot && 'state' in dot ? `, agent ${dot.state}` : ''}`}
              aria-current={active || undefined}
              onClick={() => onSelect(rect.paneId)}
              style={{
                position: 'absolute',
                top: `${rect.top}%`,
                left: `${rect.left}%`,
                width: `${rect.width}%`,
                height: `${rect.height}%`,
                padding: 1,
                background: 'none',
                border: 'none',
                cursor: 'pointer',
              }}
            >
              <span
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  position: 'relative',
                  width: '100%',
                  height: '100%',
                  borderRadius: 3,
                  background: active ? theme.cursor : `color-mix(in srgb, ${theme.foreground} 18%, transparent)`,
                  color: ink,
                  fontSize: 13,
                  lineHeight: 1,
                  fontWeight: active ? 'bold' : undefined,
                }}
              >
                {n}
                {dot && 'color' in dot && (
                  <span
                    style={{
                      position: 'absolute',
                      top: 3,
                      right: 3,
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: dot.color,
                    }}
                  />
                )}
                {dot && 'shape' in dot && (
                  // Gray in the number's color, cut with the fill, so it reads as the number does.
                  <span
                    style={
                      {
                        position: 'absolute',
                        top: 3,
                        right: 3,
                        display: 'flex',
                        '--color-icon-secondary': ink,
                        '--color-background-surface': fill,
                      } as React.CSSProperties
                    }
                  >
                    {/* The button's name says it. */}
                    <StatusDot {...shapeDot(dot.shape)} label={`Agent ${dot.state}`} aria-hidden />
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
