import { watchTextSize } from '../ui/textScale';
import { useLayoutEffect, useMemo, type ReactNode } from 'react';
import type { Theme as TerminalTheme } from '../state/types';
import { useStore } from '../state/store';
import { STARTUP_THEME, STARTUP_DISPLAY } from '../state/startupTheme';
import { getAnimations, getTerminalFontFamily } from '../state/configDefaults';
import { themeChanged } from '../ui/themeChange';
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

export function OodiTheme({ children }: { children: ReactNode }) {
  useLayoutEffect(watchTextSize, []);
  const effective = useEffectiveConfig();
  const palette = effective?.theme ?? STARTUP_THEME;
  const family = effective ? getTerminalFontFamily(effective) : STARTUP_DISPLAY.fontFamily;
  const animations = effective ? getAnimations(effective) : STARTUP_DISPLAY.animations;
  const scheme = effective?.color_palette;
  const mode = terminalColorMode(palette);
  const styleSheet = useMemo(() => {
    const inputs = { palette, scheme, fontFamily: family, animations };
    const tokens = createTokens(inputs);
    return tokenStyleSheet(tokens, mode);
  }, [palette, scheme, family, animations, mode]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = mode;
    root.toggleAttribute('data-no-animations', !animations);
  }, [mode, animations]);
  useLayoutEffect(themeChanged, [styleSheet]);
  return (
    <>
      <style data-oodi-tokens>{styleSheet}</style>
      {children}
    </>
  );
}
