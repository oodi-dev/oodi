import { chromePalette } from '../lib/chrome-colors';
import { cn } from '../ui/cn';
import { withAlpha } from '../ui/color';
import type { PaneLatexMatch } from '../lib/latexScan';
import type { Theme } from '../state/types';

interface Props {
  belowCorner?: boolean;
  theme: Theme | null;
  termFont: number;
  matches: PaneLatexMatch[];
  /** Highlight a formula's source cells in the terminal (null clears). */
  onHover: (match: PaneLatexMatch | null) => void;
  onClose: () => void;
}

/** Side panel listing the on-screen formulas of one pane, rendered by KaTeX. */
export function LatexOverlay({ belowCorner, theme, termFont, matches, onHover, onClose }: Props) {
  const c = chromePalette(theme);
  return (
    <div
      // Keep keyboard focus in the terminal.
      onMouseDown={(e) => e.preventDefault()}
      onMouseLeave={() => onHover(null)}
      className={cn('absolute right-2 bottom-2 z-5 flex flex-col overflow-hidden', belowCorner ? 'top-6' : 'top-2')}
      style={{
        width: 'min(460px, 48%)',
        background: withAlpha(c.panelBg, 0.95),
        border: `var(--border-width) solid ${c.border}`,
        borderRadius: 'var(--radius-element)',
        boxShadow: '0 8px 30px rgb(0 0 0 / 35%)',
        color: c.fg,
      }}
    >
      <div
        className="flex flex-none items-center gap-2 px-2.5 py-1.5"
        style={{
          borderBottom: `var(--border-width) solid ${c.borderDim}`,
          fontSize: Math.max(10, Math.round(termFont * 0.75)),
          color: c.fgMuted,
        }}
      >
        <span style={{ color: c.accent, fontWeight: 800 }}>∑</span>
        <span>LaTeX · {matches.length}</span>
        <span className="flex-1" />
        <button
          type="button"
          aria-label="Close LaTeX overlay"
          onClick={onClose}
          className="btm-focus-ring leading-none p-1 -m-1"
          style={{ color: c.fgMuted }}
        >
          ×
        </button>
      </div>
      <div className="flex flex-col gap-1.5 overflow-y-auto p-2">
        {matches.length === 0 && (
          <div className="p-1.5" style={{ color: c.fgDim, fontSize: termFont * 0.8 }}>
            No LaTeX on screen.
          </div>
        )}
        {matches.map((m, i) => (
          <div
            key={i}
            title={m.tex}
            onMouseEnter={() => onHover(m)}
            className={m.display ? 'px-3 py-2.5' : 'px-3 py-1.5'}
            style={{
              borderRadius: 'var(--radius-inner)',
              border: `var(--border-width) solid ${c.borderDim}`,
              background: withAlpha(c.bodyBg, 0.6),
              fontSize: Math.round(termFont * 1.1),
              overflowX: 'auto',
              overflowY: 'hidden',
            }}
            // KaTeX output, rendered with trust: false.
            dangerouslySetInnerHTML={{ __html: m.html }}
          />
        ))}
      </div>
    </div>
  );
}
