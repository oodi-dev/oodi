import { useEffect, useMemo, type ReactNode } from 'react';
import { Theme } from '@astryxdesign/core/theme';
import type { Theme as TerminalTheme } from '../state/types';
import { LayerProvider } from '@astryxdesign/core/Layer';
import { useStore } from '../state/store';
import { STARTUP_THEME, STARTUP_DISPLAY } from '../state/startupTheme';
import { getAnimations, getTerminalFontFamily } from '../state/configDefaults';
import { createAstryxTheme } from '../lib/astryx-theme';
import { createTokens, terminalColorMode, tokenStyleSheet } from '../ui/tokens';

// Config including the open settings preview.
function useEffectiveConfig() {
  const config = useStore((state) => state.config);
  const preview = useStore((state) => state.configPreview);
  const settingsOpen = useStore((state) => state.settingsOpen);
  return settingsOpen ? (preview ?? config) : config;
}

export function useTerminalPalette(): TerminalTheme {
  const effective = useEffectiveConfig();
  return effective ? effective.theme : STARTUP_THEME;
}

/** Sets oodi's design tokens and, until the migration to `src/ui/` ends, Astryx's theme from them. */
export function OodiTheme({ children }: { children: ReactNode }) {
  const effective = useEffectiveConfig();
  const palette = useTerminalPalette();
  const family = effective ? getTerminalFontFamily(effective) : STARTUP_DISPLAY.fontFamily;
  const animations = effective ? getAnimations(effective) : STARTUP_DISPLAY.animations;
  const scheme = effective?.color_palette;
  const mode = terminalColorMode(palette);
  const { styleSheet, theme } = useMemo(() => {
    const inputs = { palette, scheme, fontFamily: family, animations };
    const tokens = createTokens(inputs);
    return { styleSheet: tokenStyleSheet(tokens, mode), theme: createAstryxTheme(tokens, inputs) };
  }, [palette, scheme, family, animations, mode]);
  // Astryx's spinners turn regardless of the theme's motion; index.css stops them.
  useEffect(() => {
    document.documentElement.toggleAttribute('data-no-animations', !animations);
  }, [animations]);
  return (
    <>
      <style data-oodi-tokens>{styleSheet}</style>
      <Theme theme={theme} mode={mode}>
        <LayerProvider>{children}</LayerProvider>
      </Theme>
    </>
  );
}
