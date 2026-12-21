import { CONFIG_DEFAULTS, getTerminalFontFamily, getTerminalFontWeight } from './configDefaults';
import type { ClientConfig, ColorMode, Theme } from './types';

// First-paint fallbacks before the server's config arrives; mirror the bundled
// defaults in extras/colors/oodi-default-{dark,light}.yml (checked by a Rust test).
export const FALLBACK_DARK_THEME: Theme = {
  background: '#14110b',
  foreground: '#b5b1a5',
  cursor: '#b5b1a5',
  cursorAccent: '#14110b',
  selectionBackground: '#363329',
  black: '#14110b',
  red: '#f29199',
  green: '#80c490',
  yellow: '#cbaf53',
  blue: '#84b5eb',
  magenta: '#da96d6',
  cyan: '#59c6bc',
  white: '#b5b1a5',
  brightBlack: '#5c584c',
  brightRed: '#ffacb3',
  brightGreen: '#92e0a5',
  brightYellow: '#e9c85e',
  brightBlue: '#97d0ff',
  brightMagenta: '#f9abf5',
  brightCyan: '#65e2d7',
  brightWhite: '#efebe1',
};

export const FALLBACK_LIGHT_THEME: Theme = {
  background: '#fcf8ee',
  foreground: '#4b473d',
  cursor: '#4b473d',
  cursorAccent: '#fcf8ee',
  selectionBackground: '#cfcabe',
  black: '#fcf8ee',
  red: '#a74f58',
  green: '#3c7f50',
  yellow: '#876b00',
  blue: '#4272a4',
  magenta: '#935490',
  cyan: '#007f77',
  white: '#4b473d',
  brightBlack: '#8b8679',
  brightRed: '#993745',
  brightGreen: '#1e6f3b',
  brightYellow: '#755a00',
  brightBlue: '#2a6097',
  brightMagenta: '#843e82',
  brightCyan: '#006f68',
  brightWhite: '#1b1811',
};

export const SYSTEM_LIGHT_QUERY = '(prefers-color-scheme: light)';

/** The color mode this browser's system prefers. */
export function systemColorMode(): ColorMode {
  return window.matchMedia?.(SYSTEM_LIGHT_QUERY).matches ? 'light' : 'dark';
}

const STARTUP_KEY = 'oodi-startup-display';

/** Cache the resolved display for first paint, never a Settings preview. */
export function cacheDisplay(config: ClientConfig) {
  const { appearance, dark_theme: dark, light_theme: light } = config;
  try {
    localStorage.setItem('oodi-appearance', appearance);
    localStorage.setItem('oodi-theme-dark', JSON.stringify(dark));
    localStorage.setItem('oodi-theme-light', JSON.stringify(light));
    if (config.team_url) {
      localStorage.setItem(
        STARTUP_KEY,
        JSON.stringify({
          animations: config.animations,
          fontFamily: getTerminalFontFamily(config),
          fontWeight: getTerminalFontWeight(config),
        }),
      );
    } else localStorage.removeItem(STARTUP_KEY);
  } catch {}
}

// The loading screen has no terminals. Only chrome needs the font and motion settings.
function startupDisplay() {
  try {
    const cached = JSON.parse(localStorage.getItem(STARTUP_KEY) ?? 'null');
    if (
      typeof cached?.animations === 'boolean' &&
      typeof cached.fontFamily === 'string' &&
      typeof cached.fontWeight === 'number' &&
      Number.isFinite(cached.fontWeight)
    ) {
      return { animations: cached.animations, fontFamily: cached.fontFamily, fontWeight: cached.fontWeight };
    }
  } catch {}
  return { animations: CONFIG_DEFAULTS.animations, ...CONFIG_DEFAULTS.terminal };
}

export const STARTUP_DISPLAY = startupDisplay();

function readStartupTheme(): Theme {
  try {
    const appearance = localStorage.getItem('oodi-appearance');
    const mode = appearance === 'dark' || appearance === 'light' ? appearance : systemColorMode();
    const fallback = mode === 'light' ? FALLBACK_LIGHT_THEME : FALLBACK_DARK_THEME;
    const cached = JSON.parse(localStorage.getItem(`oodi-theme-${mode}`) ?? 'null');
    if (cached && Object.keys(fallback).every((key) => typeof cached[key] === 'string')) return cached;
    return fallback;
  } catch {
    return FALLBACK_DARK_THEME;
  }
}

export const STARTUP_THEME = readStartupTheme();
