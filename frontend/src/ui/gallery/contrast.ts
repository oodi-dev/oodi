import type { BaseTheme, Theme } from '../../state/types';
import { mix } from '../color';
import { activeLineColor, colorTokens, covered, SELECTED_TEXT } from '../tokens';

const HUES = ['blue', 'cyan', 'green', 'orange', 'pink', 'purple', 'red', 'teal', 'yellow'];

/** A base24 scheme's slots, and the palette the server maps them to (`BaseTheme::to_theme`). */
export function parseScheme(source: string): { base: BaseTheme; palette: Theme } {
  const slots = source.matchAll(/^ +base([0-9A-F]{2}): "(#[0-9a-f]{6})"/gim);
  const base = Object.fromEntries(
    [...slots].map(([, slot, color]) => ['base' + slot.toUpperCase(), color]),
  ) as BaseTheme;
  if (Object.keys(base).length !== 24) throw new Error('Expected a bundled base24 palette');
  return { base, palette: toPalette(base) };
}

const toPalette = (b: BaseTheme): Theme => ({
  foreground: b.base05,
  background: b.base00,
  cursor: b.base05,
  cursorAccent: b.base00,
  selectionBackground: b.base02,
  black: b.base00,
  red: b.base08,
  green: b.base0B,
  yellow: b.base0A,
  blue: b.base0D,
  magenta: b.base0E,
  cyan: b.base0C,
  white: b.base05,
  brightBlack: b.base03,
  brightRed: b.base12!,
  brightGreen: b.base14!,
  brightYellow: b.base13!,
  brightBlue: b.base16!,
  brightMagenta: b.base17!,
  brightCyan: b.base15!,
  brightWhite: b.base07,
});

type Fills = Record<string, string>;
export interface Check {
  name: string;
  color: string;
  fills: Fills;
  minimum: number;
}

/** Each text, icon, and control color with the fills it is drawn on, computed from the tokens as the browser does. */
export function checks(palette: Theme, base?: BaseTheme): Check[] {
  const tokens = colorTokens(palette, base);
  const token = (name: string) => tokens[`--color-${name}`];
  /** `fills` under a translucent one. */
  const under = (veil: string, fills: Fills): Fills => {
    const [r, g, b, alpha] = veil.match(/[\d.]+/g)!.map(Number);
    const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    return Object.fromEntries(Object.entries(fills).map(([name, fill]) => [name, mix(fill, hex, alpha)]));
  };
  const suffix = (text: string, fills: Fills): Fills =>
    Object.fromEntries(Object.entries(fills).map(([name, fill]) => [`${name}${text}`, fill]));
  const states = (fills: Fills, hover = token('overlay-hover'), pressed = token('overlay-pressed')): Fills => ({
    ...fills,
    ...suffix(', hovered', under(hover, fills)),
    ...suffix(', pressed', under(pressed, fills)),
  });
  const surfaces: Fills = {
    body: token('background-body'),
    surface: token('background-surface'),
    popover: token('background-popover'),
    muted: token('background-muted'),
  };
  const neutral = suffix(', neutral', under(token('neutral'), surfaces));
  const selected: Fills = { selected: token('accent-muted') };
  const rows = { ...states(surfaces), ...selected };

  const list: Check[] = [];
  const check = (name: string, color: string, fills: Fills, minimum = 4.5) =>
    list.push({ name, color, fills, minimum });
  check('primary', token('text-primary'), { ...rows, ...states(neutral) });
  check('bright', token('text-bright'), states(neutral));
  check('secondary', token('text-secondary'), { ...states(surfaces), ...neutral });
  check('gray', token('text-gray'), { ...surfaces, tint: token('background-gray') });
  for (const name of ['success', 'warning', 'error']) check(name, token(`text-${name}`), rows);
  const [darkest, lightest] = covered(token('background-body'));
  for (const name of ['primary', 'secondary'])
    check(`${name} on a cover`, token(`text-${name}`), { darkest, lightest });
  check('hovered link', mix(token('text-accent'), token('tint-hover'), 0.15), states(surfaces));
  for (const hue of HUES) {
    const color = token(`text-${hue}`);
    // Diffs tint added and removed lines with their own text color.
    const diff = ['green', 'red'].includes(hue) ? under(token(`diff-${hue}`), surfaces) : {};
    check(hue, color, { ...rows, tint: token(`background-${hue}`), ...suffix(', diff row', diff) });
  }
  check('on accent', token('on-accent'), states({ accent: token('accent') }));
  for (const status of ['success', 'warning', 'error']) {
    const muted = { muted: token(`${status}-muted`) };
    check(`on ${status}`, token(`on-${status}`), { fill: token(status) });
    // A destructive button has overlays of its own.
    const button =
      status === 'error' ? states(muted, token('error-overlay-hover'), token('error-overlay-pressed')) : {};
    check(`on muted ${status}`, token(`on-${status}-muted`), {
      ...states(muted),
      ...suffix(', button', button),
      // On a banner or permission card.
      ...states(suffix(', neutral', under(token('neutral'), muted))),
    });
  }
  const onSelected = states(selected);
  // Key caps and the neutral buttons on a question card.
  const onSelectedNeutral = states(suffix(', neutral', under(token('neutral'), selected)));
  for (const name of SELECTED_TEXT) {
    const color = tokens[`--on-selected-text-${name}`];
    // Badges keep their tint in a selected row. A gray one's state shape is secondary.
    const hue = name === 'secondary' ? 'gray' : name;
    const badge: Fills = [...HUES, 'gray'].includes(hue) ? { [`${hue} tint`]: token(`background-${hue}`) } : {};
    check(`selected ${name}`, color, { ...onSelected, ...(name === 'primary' ? onSelectedNeutral : badge) });
  }
  check('segment', tokens['--on-neutral-text-secondary'], states(neutral));

  const inverted = { inverted: token('background-inverted') };
  check('on inverted', tokens['--on-inverted-text'], inverted);
  for (const name of ['success', 'warning', 'error', 'accent'])
    check(`${name} mark on inverted`, tokens[`--on-inverted-${name}`], inverted, 3);

  check('accent control', token('accent'), surfaces, 3);
  check('control border', token('border-emphasized'), surfaces, 3);
  check('invalid border', token('error'), surfaces, 3);
  check('secondary icon', token('icon-secondary'), { ...rows, ...states(neutral) }, 3);
  // State shapes cut a neutral StatusDot's plate with its ink.
  check(
    'state shape',
    token('icon-secondary'),
    { ink: token('background-surface'), 'gray token': token('background-gray') },
    3,
  );
  // Amber in a blocked agent's yellow token.
  check('needs you shape', token('text-warning'), { 'yellow token': token('background-yellow') }, 3);
  // The bars shift 3% toward the text over the body (toolbar opacity 0) or a surface (1); tabs are hovered and pressed.
  const frame = (fill: string) => mix(token(fill), token('text-primary'), 0.03);
  const bars = { bar: frame('background-body'), 'opaque bar': frame('background-surface') };
  check('accent', token('text-accent'), {
    ...rows,
    ...neutral,
    ...states(bars),
    ...suffix(', selected nav item', under(token('neutral'), bars)),
  });
  check(
    'active line',
    activeLineColor(palette),
    {
      pane: token('background-body'),
      ...states(bars),
      // Window thumbnails frame the active pane on a dialog and on the frame's 60% body fill.
      dialog: token('background-surface'),
      thumbnail: mix(token('background-surface'), token('background-body'), 0.6),
    },
    3,
  );
  check('slider thumb', token('thumb'), { track: token('track') }, 3);
  return list;
}
