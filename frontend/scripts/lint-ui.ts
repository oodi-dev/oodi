/**
 * Checks the design system's rules (docs/engineering/design-system.md):
 *
 * Only src/ui/ imports Base UI and owns appearance. Every screen uses
 * layout utilities and the tokens in src/ui/theme.css.
 *
 * Tailwind itself reads the classes, so what counts is the CSS they generate.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parser as jsParser } from '@lezer/javascript';
import { __unstable__loadDesignSystem as loadDesignSystem } from 'tailwindcss';

function allow(file: string, why: string, ...values: string[]) {
  return values.map((text) => ({ file, text, why }));
}

/** Allowed anyway: terminal and measured surfaces. `text` is what the check reports; say why. */
export const EXCEPTIONS: { file: string; text: string; why: string }[] = [
  ...[
    'grid-cols-[3.5rem_5rem_max(4.5rem,7ch)_max(4.5rem,6ch)_5rem_5rem_5.5rem_minmax(0,1fr)]',
    'grid-cols-[3.5rem_5rem_max(4.5rem,7ch)_5rem_5.5rem_minmax(0,1fr)]',
    'grid-cols-[3.5rem_max(3.5rem,6ch)_max(3.5rem,6ch)_minmax(0,1fr)]',
  ].map((text) => ({
    file: 'components/processes/ProcessTree.tsx',
    text,
    why: 'Measured process columns fit three-digit CPU percentages in the terminal font.',
  })),
  ...[
    '#00B95C',
    '#3186FF',
    '#3941FF',
    '#749BFF',
    '#7A9DFF',
    '#B1A7FF',
    '#D97757',
    '#FBBC04',
    '#FC413D',
    '#FFE432',
    '#FFEE48',
    '#fff',
  ].map((text) => ({ file: 'components/AgentIcon.tsx', text, why: "The agents' own brand colors, in their logos." })),
  {
    file: 'components/TerminalPane.tsx',
    text: '#ffffff',
    why: "Mixed into the focus line's own color, for the bright edge that runs along it.",
  },
  ...allow(
    'components/FilePath.tsx',
    'Keep the first four characters before the file extension.',
    'min-w-[min(50%,4ch)]',
  ),
  ...allow('components/WindowView.tsx', 'Keep terminal layout while Recent windows covers the stage.', 'opacity-0'),
  ...allow('hooks/usePaneWidget.ts', 'Hide the terminal widget until measured and positioned.', 'opacity-0'),
  ...allow(
    'components/LatexOverlay.tsx',
    'Keep the formula panel under half the terminal width, with a shadow over cells and compact header glyphs.',
    'width: min(460px, 48%)',
    'boxShadow: 0 8px 30px rgb(0 0 0 / 35%)',
    'fontWeight: 800',
    'leading-none',
  ),
  ...allow('lib/paneTerminal.ts', 'Fallback selection color for a terminal with no palette.', 'rgb(80 140 255 / 30%)'),
  ...allow(
    'lib/desktopTransparency.ts',
    'Match the desktop title bar opacity.',
    'color-mix(in srgb, ${color} ${alpha * 100}%, transparent)',
  ),
  ...allow(
    'lib/popupGlass.ts',
    'Blend popups with the terminal using the configured opacity.',
    'color-mix(in srgb, var(--color-background-popover) var(--btm-popup-opacity, 85%), transparent)',
    'color-mix(in srgb, var(--color-background-popover) ${100 - blend}%, transparent)',
    'color-mix(in srgb, var(--color-background-body) var(--btm-blend-alpha, 100%), transparent)',
  ),
  ...allow(
    'lib/nativeEditor/features.ts',
    'Highlight other uses of the symbol without obscuring its syntax colors.',
    'color-mix(in srgb, var(--btm-editor-fg) 12%, transparent)',
    'color-mix(in srgb, var(--btm-editor-fg) 8%, transparent)',
  ),
  ...allow(
    'lib/nativeEditor/gitSigns.ts',
    'Distinguish inserted and deleted lines and words in the editor.',
    '1px solid color-mix(in srgb, var(--btm-editor-blue) 50%, transparent)',
    'color-mix(in srgb, var(--btm-editor-blue) 10%, transparent)',
    'color-mix(in srgb, var(--btm-editor-red) 14%, transparent)',
    'color-mix(in srgb, var(--btm-editor-red) 30%, transparent)',
    'color-mix(in srgb, var(--btm-editor-green) 12%, transparent)',
    'color-mix(in srgb, var(--btm-editor-green) 28%, transparent)',
  ),
  ...allow(
    'lib/nativeEditor/problems.ts',
    'Tint selected diagnostics with the editor selection color.',
    'color-mix(in srgb, var(--btm-editor-selection) 50%, transparent)',
  ),
  ...allow(
    'lib/nativeEditor/theme.ts',
    'Blend the active line, search matches and matching brackets with the editor background.',
    'color-mix(in srgb, var(--btm-editor-fg) 5%, transparent)',
    'color-mix(in srgb, var(--btm-editor-blue) 25%, transparent)',
    'color-mix(in srgb, var(--btm-editor-yellow) 30%, transparent)',
    '1px solid color-mix(in srgb, ${theme.yellow} 60%, transparent)',
    'color-mix(in srgb, var(--btm-editor-yellow) 55%, transparent)',
    'color-mix(in srgb, var(--btm-editor-cyan) 30%, transparent)',
  ),
  ...allow(
    'lib/nativeEditor/virtualText.ts',
    'Tint virtual text with its own foreground color.',
    'color-mix(in srgb, currentColor 12%, transparent)',
  ),
  ...allow('index.css', 'Keep toasts readable on wide screens.', 'width: min(100%, 400px)'),
  ...allow(
    'index.css',
    'Fit rounded ends and continuation arrows in thin timeline bars.',
    'border-radius: 3px',
    '--timeline-arrow: 5px',
  ),
  ...allow(
    'index.css',
    'The chat reserves space for the transcript, requests and composer in short panes.',
    'max-height: min(30cqh, max(3.5rem, 100cqh - 256px))',
    'max-height: min(10rem, 20cqh)',
    '--request-controls: 284px',
    'max-height: clamp(44px, 100cqh - 100px, 76px)',
    'min-height: 46px',
    'max-height: min(26rem, max(15.5rem, 45cqh))',
    'max-height: min(26rem, max(15.5rem, 48cqh))',
    'background: linear-gradient(to bottom, transparent, var(--btm-chat-background) 24px)',
    'height: calc(8 * (100% - 100cqh + 10000px))',
    'max-height: calc(100cqh - 32px)',
    'max-height: min(26rem, max(13rem, 45cqh))',
    'max-height: max(44px, 100cqh - 138px)',
    '--room: calc(100cqh - 320px)',
    'max-height: clamp(1lh, 100cqh - var(--request-controls, 272px), 112px)',
    'flex: 1 1 8rem',
    'max-height: max(64px, 100cqh - 138px)',
    'padding-inline: 5px',
    'max-height: calc(100cqh - 10px)',
    'padding: 2px 5px',
    'max-height: max(76px, 100cqh - 138px)',
    'max-height: 44px',
  ),
  ...allow(
    'components/panes.css',
    'Cap thumbnail gaps in pixels so even small splits leave room for terminal cells.',
    'inset: min(3px, 5cqmin)',
    'padding: min(4px, 10cqmin)',
  ),
  ...allow(
    'components/panes.css',
    'Dim inactive previews while keeping the text legible, and highlight a hovered pane without resizing it.',
    'opacity: 0.6',
    'transition: border-color 100ms ease, box-shadow 100ms ease, background 100ms ease, opacity 100ms ease',
    'box-shadow: 0 0 0 var(--border-width) var(--thumbnail-edge), 0 0 18px var(--thumbnail-glow)',
  ),
  ...allow(
    'components/panes.css',
    'Scale pane numbers to the viewport and double the active border to fit two strokes.',
    'font: var(--font-weight-bold) clamp(1.5rem, 8vmin, 6rem) / 1 var(--oodi-font)',
    'border: calc(2 * var(--pane-line-width)) double currentColor',
  ),
  ...allow(
    'index.css',
    'The terminal and opaque surfaces share the inactive tint and animated focus line.',
    'opacity: 0.3',
    'animation: btm-bloom 0.3s cubic-bezier(0.2, 0.8, 0.2, 1)',
    '--btm-inactive-tint: color-mix(in srgb, var(--color-text-primary) var(--btm-inactive-shift), transparent)',
    'opacity: calc(1 - var(--btm-inactive-fade))',
    'background: color-mix( in srgb, var(--color-text-primary) calc(var(--btm-inactive-shift) / var(--btm-inactive-fade)), var(--color-background-body) )',
    'background: linear-gradient( to right, transparent calc(var(--btm-bi-pct) - 20%), var(--btm-border-edge) var(--btm-bi-pct) )',
    'animation: btm-fade-out 0.25s linear var(--btm-border-speed) forwards',
  ),
  ...allow(
    'index.css',
    'The highlight travels the width of the working label.',
    '--btm-shimmer: color-mix(in oklab, currentColor, light-dark(black, white) 70%)',
    'background-image: linear-gradient(90deg, currentColor 40%, var(--btm-shimmer) 50%, currentColor 60%)',
    'background-size: 300% 100%',
    'animation: btm-agent-shimmer 2s ease-in-out infinite',
    'background-position: 100% 0',
    'animation: btm-agent-shimmer 2.4s ease-in-out infinite',
  ),
  ...allow(
    'index.css',
    'The timeline distinguishes overlapping bars by pattern and tint.',
    'background: color-mix(in oklab, var(--btm-seg) 18%, transparent)',
    'background: color-mix(in oklab, var(--btm-seg) 35%, transparent)',
    'background: repeating-linear-gradient(135deg, var(--btm-seg) 0 1.5px, transparent 1.5px 5px), color-mix(in oklab, var(--btm-seg) 10%, var(--color-background-body))',
    'opacity: 0.4',
    'border-inline: var(--border-width) dashed color-mix(in oklab, var(--color-text-secondary) 60%, transparent)',
    'background: color-mix(in oklab, var(--color-text-secondary) 10%, transparent)',
  ),
  ...allow(
    'index.css',
    'The configured toolbar and dialog glass blends with the terminal.',
    'backdrop-filter: blur(var(--btm-backdrop-blur, 2px)) !important',
    'background-color: color-mix( in srgb, light-dark(#011228, #111112) calc(var(--btm-backdrop-dim, 0.5) * 100%), transparent ) !important',
    '-webkit-backdrop-filter: blur(var(--btm-toolbar-blur, 40px)) saturate(var(--btm-toolbar-saturate, 1))',
    'backdrop-filter: blur(var(--btm-toolbar-blur, 40px)) saturate(var(--btm-toolbar-saturate, 1))',
    '--btm-frame: color-mix( in srgb, var(--color-text-primary) var(--btm-frame-shift), color-mix(in srgb, var(--color-background-surface) var(--btm-toolbar-opacity, 0%), var(--color-background-body)) )',
    'background-image: linear-gradient( color-mix(in srgb, var(--color-text-primary) var(--btm-frame-shift), transparent) 0 0 ) !important',
    'background-color: color-mix( in srgb, var(--color-background-surface) var(--btm-toolbar-opacity, 0%), transparent ) !important',
  ),
];

/** Palette, typography and color definitions, outside screen styling. */
const DEFINITIONS = new Set([
  'ui/color.ts',
  'ui/tokens.ts',
  'ui/theme.css',
  'state/startupTheme.ts', // The bundled fallback palettes, also read by Rust.
  'fonts.css', // Font faces and their available weights.
  'lib/swatchColor.ts', // Parsing and serializing CSS color values.
  'shaders/Aquarium.ts', // The wallpaper's own artwork.
]);

const frontend = path.dirname(import.meta.dir);
const src = path.join(frontend, 'src');

export type Zone = 'app' | 'ui';
export interface Problem {
  line: number;
  text: string;
  rule: string;
}

// ── Tailwind ─────────────────────────────────────────────────────────────────

const theme = readFileSync(path.join(src, 'ui/theme.css'), 'utf8');
const tailwind = readFileSync(path.join(frontend, 'node_modules/tailwindcss/theme.css'), 'utf8');
const utilities = '\n@tailwind utilities;';
const ours = await loadDesignSystem(tailwind + theme + utilities);
/** With Tailwind's own names too, to tell those from words that are no utility. */
const stock = await loadDesignSystem(tailwind + theme.replace(/^\s*--[\w-]+-\*: initial;$/gm, '') + utilities);

/** What `src/ui/` decides for the screens: its properties, and the tokens a subtree can replace (`on-selected`). */
const APPEARANCE =
  /^(color|(accent|caret)-color|background(-\w+)*|border(?!-(collapse|spacing))(-\w+)*|box-shadow|fill|stroke|opacity|outline(-\w+)?|font(-\w+)*|line-height|letter-spacing|text-(decoration|transform|shadow)(-\w+)*|--(color|font|on|radius|shadow|text)-[\w-]+|--tw-(drop-shadow|gradient|(inset-)?(ring|shadow))[\w-]*)$/;

/** The properties a class sets, or null if it is none of ours. */
const properties = new Map<string, string[] | null>();
function propertiesOf(name: string): string[] | null {
  let found = properties.get(name);
  if (found === undefined) {
    const css = ours.candidatesToCss([name])[0];
    // Without the @property rules after it.
    const rule = css?.split('@property')[0];
    found = rule ? [...rule.matchAll(/^\s*(-{0,2}[a-z][\w-]*):/gm)].map(([, property]) => property) : null;
    properties.set(name, found);
  }
  return found;
}

/** Whether a class is one of Tailwind's own that `theme.css` removes. */
const isRemoved = (name: string) => !propertiesOf(name) && stock.candidatesToCss([name])[0] !== null;

// ── Values ───────────────────────────────────────────────────────────────────

const COLOR =
  /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;
const COLOR_NAMES =
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
  'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod ' +
  'darkgr[ae]y darkgreen darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
  'darkslateblue darkslategr[ae]y darkturquoise darkviolet deeppink deepskyblue dimgr[ae]y dodgerblue firebrick ' +
  'floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gr[ae]y green greenyellow honeydew hotpink ' +
  'indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
  'lightgoldenrodyellow lightgr[ae]y lightgreen lightpink lightsalmon lightseagreen lightskyblue lightslategr[ae]y ' +
  'lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid ' +
  'mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue ' +
  'mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod ' +
  'palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red ' +
  'rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategr[ae]y ' +
  'snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen';
const NAMED_COLOR = new RegExp(`(?<![\\w-])(?:${COLOR_NAMES.replaceAll(' ', '|')})(?![\\w-])`, 'i');
/** An absolute length or time. Relative ones (`%`, `em`, `dvh`, `cqw`, `fr`) follow something. */
const SIZE = /(?<![\w.#-])[-+]?(?:\d*\.)?\d+(?:px|rem|pt|pc|in|cm|mm|ch|ex|ms|s)(?![\w-])/gi;
const NUMBER = /(?<![\w.#-])[-+]?(?:\d*\.)?\d+/g;
const KEYWORD = /^(inherit|initial|revert|unset)$/i;
const hasNonzero = (value: string, pattern: RegExp) =>
  (value.match(pattern) ?? []).some((number) => parseFloat(number) !== 0);

/** Whether `property` gets a color or size that is no token. */
function isArbitrary(property: string, value: string): boolean {
  if (!APPEARANCE.test(property)) return COLOR.test(value) || hasNonzero(value, SIZE);
  // What is left has no variables, and thus no tokens. Their fallbacks stay.
  const rest = value.replace(/var\(\s*--[\w-]+\s*\)/g, ' ').trim();
  if (property === 'opacity' && Number(rest) === 1) return false;
  if (/^(--)?font(-family.*)?$/.test(property) && rest && !KEYWORD.test(rest)) return true;
  return COLOR.test(rest) || NAMED_COLOR.test(rest) || hasNonzero(rest, NUMBER);
}

const ARBITRARY = 'arbitrary value; use a token from src/ui/theme.css';

/** Why a class breaks the rules of `zone`, if it does. `isClass` is whether it is surely one, not a word. */
function checkClass(name: string, zone: Zone, isClass: boolean): string | null {
  const properties = propertiesOf(name);
  if (!properties) {
    // `rounded` and `shadow` are words too.
    const removed = (isClass || /[-:]/.test(name)) && isRemoved(name);
    return removed ? "Tailwind's own; use a token from src/ui/theme.css" : null;
  }
  // Hiding text for screen readers sets a border width, but no look.
  const appearance = !/(^|:)(not-)?sr-only$/.test(name) && properties.some((property) => APPEARANCE.test(property));
  for (const candidate of ours.parseCandidate(name)) {
    if (candidate.kind === 'arbitrary') {
      if (isArbitrary(candidate.property, candidate.value)) return ARBITRARY;
      continue;
    }
    if (candidate.kind !== 'functional') continue;
    if (candidate.modifier && appearance) return 'opacity or line height of its own; use a token from src/ui/theme.css';
    if (candidate.value?.kind === 'arbitrary') {
      const { value } = candidate.value;
      if (properties.some((property) => isArbitrary(property, value))) return ARBITRARY;
    } else if (/^(duration|delay)$/.test(candidate.root) && /^\d/.test(candidate.value?.value ?? '')) {
      return 'time of its own; use duration-fast, -medium, or -layout';
    }
  }
  if (zone === 'app' && isClass && appearance) return 'appearance belongs in src/ui/; use a component or add a variant';
  return null;
}

// ── Source files ─────────────────────────────────────────────────────────────

const tsParser = jsParser.configure({ dialect: 'jsx ts' });
type SyntaxNode = ReturnType<typeof tsParser.parse>['topNode'];
/** Style properties whose numbers aren't lengths. */
const UNITLESS =
  /^(zIndex|order|flex(Grow|Shrink)?|aspectRatio|grid(Row|Column|Area)(Start|End)?|scale|zoom|columnCount)$/;
const kebab = (key: string) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

export function checkSource(source: string, zone: Zone): Problem[] {
  const problems: Problem[] = [];
  const report = (at: number, text: string, rule: string) =>
    problems.push({ line: source.slice(0, at).split('\n').length, text, rule });
  const read = (node: SyntaxNode) => source.slice(node.from, node.to);

  function checkImport(node: SyntaxNode, from: string) {
    if (zone !== 'ui' && /^@base-ui\//.test(from)) report(node.from, from, 'only src/ui/ imports Base UI');
  }

  /** Recognize props in JSX and in objects passed to a component. */
  function propName(node: SyntaxNode): string | null {
    for (let parent = node.parent; parent; parent = parent.parent) {
      const first = parent.firstChild!;
      if (parent.name === 'JSXAttribute') return read(first);
      if (parent.name === 'Property' && first.to <= node.from) {
        const key = read(first).replace(/^['"]|['"]$/g, '');
        if (key === 'style' || key === 'className') return key;
      }
      if (
        parent.name === 'AssignmentExpression' &&
        first.name === 'MemberExpression' &&
        /\.className$/.test(read(first))
      )
        return 'className';
      if (
        parent.name === 'BinaryExpression' &&
        /^(as|satisfies)$/.test(first.nextSibling?.name ?? '') &&
        /\bCSSProperties\b/.test(read(parent.lastChild!))
      )
        return 'style';
      if (parent.name === 'VariableDeclaration') {
        const type = parent.getChild('TypeAnnotation');
        return type && /\bCSSProperties\b/.test(read(type)) ? 'style' : null;
      }
    }
    return null;
  }

  /**
   * A literal in `style={{ … }}`, which is for measured values: the whole value,
   * a branch of it, or its fallback. Within a calculation it may be measured.
   */
  function checkStyle(literal: SyntaxNode) {
    let node = literal;
    let property = node.parent;
    for (; property && property.name !== 'Property'; node = property, property = property.parent) {
      const first = property.firstChild!;
      const isValue =
        property.name === 'ParenthesizedExpression' ||
        (property.name === 'UnaryExpression' && /^[-+]/.test(read(property))) ||
        // Not the conditions.
        (property.name === 'ConditionalExpression' && node.from !== first.from) ||
        (property.name === 'BinaryExpression' &&
          /^(\?\?|\|\||&&)$/.test(read(first.nextSibling!)) &&
          (node.from !== first.from || read(first.nextSibling!) !== '&&'));
      if (!isValue) return;
      if (property.name === 'UnaryExpression') literal = property;
    }
    if (!property?.firstChild || node.from === property.firstChild.from) return;
    const key = read(property.firstChild).replace(/['"]/g, '');
    if (key.startsWith('--')) return;
    const raw = read(literal).replace(/^['"`]|['"`]$/g, '');
    const value = raw.replace(/\$\{[^}]*\}/g, '');
    const isNumber = !/^(String|TemplateString)$/.test(literal.name);
    const name = kebab(key);
    // React adds `px` to a number.
    const isLength = isNumber && !APPEARANCE.test(name) && !UNITLESS.test(key);
    if (isLength ? hasNonzero(value, NUMBER) : isArbitrary(name, value)) {
      report(literal.from, `${key}: ${raw}`, 'style is for measured values; use a class');
      return true;
    }
  }

  function checkText(node: SyntaxNode, name: string | null, from: number, to: number) {
    const text = source.slice(from, to);
    if (/^(fill|stroke|stopColor|floodColor)$/.test(name ?? '') && NAMED_COLOR.test(text))
      report(from, text, ARBITRARY);
    // Keep the whole color expression, including spaces and interpolations.
    // Tailwind classes have their own check below.
    const words = [...text.matchAll(/\S+/g)];
    if (words.some(([word]) => COLOR.test(word) && !propertiesOf(word)))
      report(from, read(node).slice(1, -1), ARBITRARY);
    if (name && !/class(name)?$/i.test(name)) return;
    let isClass = name !== null;
    for (let parent = node.parent; parent && !isClass; parent = parent.parent)
      isClass = parent.name === 'CallExpression' && /^(cn|clsx|cva)\b/.test(read(parent));
    isClass ||= words.length > 1 && words.every(([word]) => propertiesOf(word) || isRemoved(word));
    for (const { 0: word, index } of words) {
      const why = checkClass(word, zone, isClass);
      if (why) report(from + index, word, why);
    }
  }

  tsParser.parse(source).iterate({
    enter({ node }) {
      if (node.name === 'Number') {
        if (propName(node) === 'style') checkStyle(node);
        return;
      }
      if (!/^(String|TemplateString|JSXAttributeValue)$/.test(node.name)) return;
      const parent = node.parent!;
      if (/^(Import|Export)Declaration$/.test(parent.name) || /^import\s*\(/.test(read(parent))) {
        checkImport(node, read(node).slice(1, -1));
        return;
      }
      if (parent.name === 'LiteralType') return;
      const name = propName(node);
      if (name === 'style' && checkStyle(node)) return;
      // The text between `${…}`, whose own strings come later.
      let from = node.from + 1;
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.name !== 'Interpolation') continue;
        checkText(node, name, from, child.from);
        from = child.to;
      }
      checkText(node, name, from, node.to - 1);
    },
  });
  return problems;
}

export function checkStyles(source: string, zone: Zone): Problem[] {
  const problems: Problem[] = [];
  const report = (at: number, text: string, rule: string) =>
    problems.push({ line: source.slice(0, at).split('\n').length, text, rule });
  const blank = (text: string) => text.replace(/[^\n]/g, ' ');
  // Without what may hold a brace or semicolon that is no syntax.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(["'])((?:\\[\s\S]|(?!\1)[^\\\n])*)\1/g, (_, quote, text) => quote + blank(text) + quote)
    .replace(/(?<=url\()[^"')]*(?=\))/g, blank);
  for (const { 0: statement, 1: end, index } of code.matchAll(/[^{};]+([{};]|$)/g)) {
    const text = statement.replace(/[{};]$/, '').trim();
    const at = index + statement.search(/\S/);
    if (end === '{') continue;
    if (text.startsWith('@apply')) {
      for (const { 0: word, index: offset } of text.matchAll(/(?<=\s)\S+/g)) {
        const why = checkClass(word, zone, true);
        if (why) report(at + offset, word, why);
      }
    } else if (!text.startsWith('@')) {
      const [, property, value] = /^([\w-]+)\s*:([\s\S]*)$/.exec(text) ?? [];
      if (property && isArbitrary(property, value.trim())) {
        // Match exceptions against the declaration before masking strings and URLs.
        report(at, source.slice(at, at + text.length).replace(/\s+/g, ' '), ARBITRARY);
      }
    }
  }
  return problems;
}

function run(): string[] {
  const output: string[] = [];
  const unused = new Set(EXCEPTIONS);
  const files = (readdirSync(src, { recursive: true }) as string[])
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => /\.(tsx?|css)$/.test(file) && !file.startsWith('generated/') && !DEFINITIONS.has(file));
  for (const file of files.sort()) {
    const source = readFileSync(path.join(src, file), 'utf8');
    const check = file.endsWith('.css') ? checkStyles : checkSource;
    for (const { line, text, rule } of check(source, file.startsWith('ui/') ? 'ui' : 'app')) {
      const exception = EXCEPTIONS.find((entry) => entry.file === file && entry.text === text);
      if (exception) unused.delete(exception);
      else output.push(`frontend/src/${file}:${line}: ${text}: ${rule}`);
    }
  }
  for (const { file, text } of unused) output.push(`scripts/lint-ui.ts: unused exception for ${file}: ${text}`);
  return output;
}

if (import.meta.main) {
  const problems = run();
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} break(s) of the design system's rules. See docs/engineering/design-system.md.`);
    process.exit(1);
  }
}
