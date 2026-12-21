import type { ConfigUpdate } from '../generated/protocol';
import { getFontWeightRange, getTerminalFontFamily, getTerminalFontWeight } from './configDefaults';
import type { ClientConfig, ColorMode } from './types';

const fields = [
  'appearance',
  'animations',
  'colors_dark',
  'colors_light',
  'font_family',
  'font_weight',
  'font_size',
] as const;
type Field = (typeof fields)[number];
export type DisplayPreferences = Pick<ConfigUpdate, Field>;
export const DISPLAY_PREFIX = 'oodi-team-display-';

export function splitDisplayUpdate(update: ConfigUpdate, team: boolean) {
  const shared = { ...update };
  const personal: DisplayPreferences = {};
  if (team) {
    for (const key of fields) {
      if (!(key in shared)) continue;
      Object.assign(personal, { [key]: shared[key] });
      delete shared[key];
    }
  }
  return { shared, personal };
}

// A quota failure can leave storage readable but stale for just one field.
const memoryOnly = new Set<Field>();

// Separate keys let tabs change different fields concurrently.
export function readDisplayPreferences(previous: DisplayPreferences) {
  const result: DisplayPreferences = {};
  for (const key of fields) {
    let raw;
    try {
      raw = localStorage.getItem(DISPLAY_PREFIX + key);
    } catch {
      return { stored: null, current: previous };
    }
    if (raw === null) continue;
    try {
      const value: unknown = JSON.parse(raw);
      switch (key) {
        case 'appearance':
          if (value === 'auto' || value === 'dark' || value === 'light') result[key] = value;
          break;
        case 'animations':
          if (typeof value === 'boolean') result[key] = value;
          break;
        case 'font_size':
          if (typeof value === 'number' && Number.isInteger(value) && value >= 8 && value <= 36) result[key] = value;
          break;
        case 'font_weight':
          if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 900) result[key] = value;
          break;
        default:
          if (typeof value === 'string' && value.trim()) result[key] = value.trim();
      }
    } catch {
      // A malformed preference shouldn't hide the other choices.
    }
  }
  if (!memoryOnly.size) return { stored: result, current: result };
  const current = { ...result };
  for (const key of memoryOnly) {
    if (previous[key] === undefined) delete current[key];
    else Object.assign(current, { [key]: previous[key] });
  }
  return { stored: result, current };
}

export function writeDisplayPreferences(patch: DisplayPreferences | null): boolean {
  let saved = true;
  for (const key of fields) {
    if (patch !== null && patch[key] === undefined) continue;
    try {
      if (patch === null) localStorage.removeItem(DISPLAY_PREFIX + key);
      else localStorage.setItem(DISPLAY_PREFIX + key, JSON.stringify(patch[key]));
      memoryOnly.delete(key);
    } catch {
      memoryOnly.add(key);
      saved = false;
    }
  }
  return saved;
}

export function resolveDisplay(server: ClientConfig, prefs: DisplayPreferences, system: ColorMode): ClientConfig {
  if (!server.team_url) return server;
  const appearance = prefs.appearance ?? server.appearance;
  const mode = appearance === 'auto' ? system : appearance;
  const terminal = { ...server.terminal };
  if (prefs.font_family) terminal.fontFamily = prefs.font_family;
  if (prefs.font_size !== undefined) terminal.fontSize = prefs.font_size;
  if (prefs.font_family || prefs.font_weight !== undefined) {
    const family = prefs.font_family ?? getTerminalFontFamily(server);
    const { min, max } = getFontWeightRange(server.fonts, family);
    terminal.fontWeight = Math.min(max, Math.max(min, prefs.font_weight ?? getTerminalFontWeight(server)));
  }
  const config = { ...server, appearance, terminal, animations: prefs.animations ?? server.animations };
  for (const variant of ['dark', 'light'] as const) {
    const name = prefs[`colors_${variant}`];
    if (!name || !server.color_schemes.includes(name) || !server.color_scheme_themes[name]) continue;
    config[`colors_${variant}`] = name;
    config[`${variant}_source`] = name;
    config[`${variant}_theme`] = server.color_scheme_themes[name];
  }
  config.color_mode = mode;
  config.theme = config[`${mode}_theme`];
  config.color_scheme = config[`${mode}_source`];
  config.color_palette = server.color_scheme_palettes[config.color_scheme];
  return config;
}
