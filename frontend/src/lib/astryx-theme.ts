/**
 * Feeds oodi's tokens (`src/ui/tokens.ts`) to Astryx until the last component
 * has moved to `src/ui/`, so both libraries draw the same. Colors, scales, and
 * contrast belong in the tokens; only Astryx's component overrides are here.
 */
import { defineTheme, type TokenName, type TokenValue } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral';
import { CODE_FALLBACKS, safePalette, SELECTED_TEXT, UI_FONT, type TokenInputs, type Tokens } from '../ui/tokens';

export function createAstryxTheme(
  tokens: Tokens,
  { palette, fontFamily, animations }: Pick<TokenInputs, 'palette' | 'fontFamily' | 'animations'>,
) {
  const { green, yellow, red } = safePalette(palette);
  return defineTheme({
    name: 'oodi',
    extends: neutralTheme,
    // The neutral theme's type scale for touch devices, which equals oodi's, takes the fonts from here.
    typography: { body: UI_FONT, heading: UI_FONT, code: { family: fontFamily, fallbacks: CODE_FALLBACKS } },
    // Astryx's own bands (`tokens` has the durations oodi uses). 5 ms, which it rounds to, turns motion off.
    ...(animations ? {} : { motion: { fast: 5, medium: 5, ratio: 1 } }),
    tokens: {
      ...(tokens as Partial<Record<TokenName, TokenValue>>),
      // The neutral theme fixes it at 28px.
      '--radius-chat': 'var(--radius-container)',
    },
    components: {
      kbd: { base: { fontFamily: 'var(--font-family-code)' } },
      // `--btm-tab-line` grays the window tabs' underline (`StatusBar`).
      'tab-indicator': { selected: { backgroundColor: 'var(--btm-tab-line, var(--color-accent))' } },
      // Its placeholder and descriptions are on a neutral fill.
      selector: { 'variant:secondary': { '--color-text-secondary': 'var(--color-text-primary)' } },
      item: {
        selected: Object.fromEntries(
          SELECTED_TEXT.map((name) => [`--color-text-${name}`, tokens[`--on-selected-text-${name}`]]),
        ),
      },
      'segmented-control-item': { base: { '--color-text-secondary': tokens['--on-neutral-text-secondary'] } },
      slider: { base: { '--color-accent': tokens['--color-thumb'] } },
      // An opaque fill with its own ink, so initials read on any surface and theme.
      'avatar-fallback': {
        base: { backgroundColor: 'var(--color-accent)', color: 'var(--color-on-accent)' },
      },
      // Palette surfaces instead of the inverted foreground slab.
      toast: {
        base: {
          backgroundColor: 'var(--color-background-popover)',
          border: '1px solid var(--color-border)',
        },
        'type:error': {
          backgroundColor: 'var(--color-error-muted)',
          borderColor: 'var(--color-border-red)',
        },
      },
    },
    localTokens: {
      '--astryx-theme-neutral-color-status-fill-accent': tokens['--color-accent'],
      '--astryx-theme-neutral-color-status-fill-success': green,
      '--astryx-theme-neutral-color-status-fill-warning': yellow,
      '--astryx-theme-neutral-color-status-fill-error': red,
      '--astryx-theme-neutral-color-status-muted-accent': tokens['--color-accent-muted'],
      '--astryx-theme-neutral-color-destructive-overlay-hover': tokens['--color-error-overlay-hover'],
      '--astryx-theme-neutral-color-destructive-overlay-pressed': tokens['--color-error-overlay-pressed'],
    },
  });
}
