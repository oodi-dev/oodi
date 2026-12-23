/** Color math for the tokens: blending, WCAG contrast, and chart colors. Colors are `#rrggbb`. */

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/** The channels of a `#rrggbb` color (0–255), or null for anything else. */
export function parseHex(hex: string): [number, number, number] | null {
  const h = hex.trim().replace('#', '');
  if (h.length !== 6) return null;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return [r, g, b];
}

export function toHex(r: number, g: number, b: number): string {
  return `#${clampByte(r).toString(16).padStart(2, '0')}${clampByte(g)
    .toString(16)
    .padStart(2, '0')}${clampByte(b).toString(16).padStart(2, '0')}`;
}

/** Return `color` with the given alpha as an `rgba()` string. */
export function withAlpha(color: string, alpha: number): string {
  const rgb = parseHex(color);
  if (!rgb) return color;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

/** Linear blend of two hex colors: `t=0` → `a`, `t=1` → `b`. */
export function mix(a: string, b: string, t: number): string {
  const ca = parseHex(a);
  const cb = parseHex(b);
  if (!ca || !cb) return a;
  return toHex(ca[0] + (cb[0] - ca[0]) * t, ca[1] + (cb[1] - ca[1]) * t, ca[2] + (cb[2] - ca[2]) * t);
}

/** WCAG relative luminance (0 to 1). */
export function luminance(color: string): number {
  const channels = color
    .replace('#', '')
    .match(/.{2}/g)
    ?.map((channel) => {
      const value = parseInt(channel, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
  return channels?.length === 3 ? channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722 : 0;
}

export function contrastRatio(a: string, b: string): number {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

/** The least contrast `color` has with any of `fills`. */
function minContrast(color: string, fills: string[]): number {
  return Math.min(...fills.map((fill) => contrastRatio(color, fill)));
}

/**
 * `color`, moved toward white or black until it has `minimum` contrast on
 * every fill, or as near to it as any step gets. Fills mixed from the color
 * itself, such as a diff row's tint, come from a function.
 */
export function readableColor(
  color: string,
  background: string | string[] | ((color: string) => string[]),
  minimum = 4.5,
): string {
  const fills = typeof background === 'function' ? background : () => [background].flat();
  const contrast = (candidate: string) => minContrast(candidate, fills(candidate));
  let best = color;
  if (contrast(best) >= minimum) return best;
  const targets = ['#000000', '#ffffff'].sort((a, b) => contrast(b) - contrast(a));
  for (const target of targets) {
    for (let step = 1; step <= 20; step++) {
      const candidate = mix(color, target, step / 20);
      if (contrast(candidate) >= minimum) return candidate;
      if (contrast(candidate) > contrast(best)) best = candidate;
    }
  }
  return best;
}

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

function toOklch(color: string): [number, number, number] {
  const [r, g, b] = (color.replace('#', '').match(/.{2}/g) ?? []).map((c) => toLinear(parseInt(c, 16) / 255));
  const [l, m, s] = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b2 = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(a, b2), Math.atan2(b2, a)];
}

function fromOklch(L: number, C: number, h: number): number[] {
  const [a, b] = [C * Math.cos(h), C * Math.sin(h)];
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/**
 * A theme hue as a chart mark, at `shade` (0 to 1) of the lightness range for
 * this background. Terminal palettes are often pastel and close in lightness,
 * which colorblind readers can't tell apart.
 */
export function chartColor(color: string, background: string, shade: number): string {
  const dark = contrastRatio('#ffffff', background) > contrastRatio('#000000', background);
  const [low, high] = dark ? [0.5, 0.665] : [0.45, 0.62];
  const target = low + shade * (high - low);
  const [, C, h] = toOklch(color);
  // Reduce chroma only as far as the hue needs to stay in sRGB.
  let chroma = Math.max(C, 0.14);
  let rgb = fromOklch(target, chroma, h);
  while (rgb.some((v) => v < 0 || v > 1) && chroma > 0.102) {
    chroma -= 0.002;
    rgb = fromOklch(target, chroma, h);
  }
  const hex = rgb
    .map((v) =>
      Math.round(fromLinear(Math.min(1, Math.max(0, v))) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
  return readableColor(`#${hex}`, background, 3);
}
