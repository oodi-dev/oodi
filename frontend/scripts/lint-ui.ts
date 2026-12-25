/**
 * Checks the design system's rules (docs/engineering/design-system.md):
 *
 * - Everywhere: only `src/ui/` imports Base UI, and no class uses one of
 *   Tailwind's own colors, sizes, or radii, which `src/ui/theme.css` removes.
 * - In `src/ui/` and `MIGRATED`: no Astryx, and no arbitrary colors or sizes.
 * - In `MIGRATED`: utilities for layout only. Appearance is `src/ui/`'s.
 *
 * Tailwind itself reads the classes, so what counts is the CSS they generate.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parser as jsParser } from '@lezer/javascript';
import { __unstable__loadDesignSystem as loadDesignSystem } from 'tailwindcss';

/**
 * Files and directories (ending in `/`) under `src/` that no longer use
 * Astryx. Add a screen when its migration lands.
 */
export const MIGRATED: string[] = [
  'App.tsx',
  'components/AccessTokens.tsx',
  'components/AccountMenu.tsx',
  'components/AgentBroadcastDialog.tsx',
  'components/AgentIcon.tsx',
  'components/AgentLimitsPanel.tsx',
  'components/AgentMarkdown.tsx',
  'components/AgentUsageView.tsx',
  'components/AppFrame.tsx',
  'components/AppNav.tsx',
  'components/AuthGate.tsx',
  'components/AutomationPausedBanner.tsx',
  'components/BrowserSurface.tsx',
  'components/ChatComposer.tsx',
  'components/ChatContext.tsx',
  'components/ChatMenu.tsx',
  'components/ChatRows.tsx',
  'components/ChatScroller.tsx',
  'components/ChatSurface.tsx',
  'components/CommandPalette.tsx',
  'components/ConfigErrorBanner.tsx',
  'components/ConfigPage.tsx',
  'components/ConfirmDialog.tsx',
  'components/ConnectSettings.tsx',
  'components/ConnectionBanner.tsx',
  'components/EditorKeys.tsx',
  'components/EditorMenu.tsx',
  'components/EditorSearch.tsx',
  'components/FileBrowserOverlay.tsx',
  'components/ForgeBadge.tsx',
  'components/FormFields.tsx',
  'components/GitIndicators.tsx',
  'components/GoTo.tsx',
  'components/HealthPanel.tsx',
  'components/InfoDialog.tsx',
  'components/KeyOverlay.tsx',
  'components/KeysDialog.tsx',
  'components/LocationBar.tsx',
  'components/MemberAvatar.tsx',
  'components/MobileKeyBar.tsx',
  'components/MultipassButton.tsx',
  'components/NativeEditor.tsx',
  'components/NotificationToasts.tsx',
  'components/NvimSurface.tsx',
  'components/NvimWidgets.tsx',
  'components/Overlay.tsx',
  'components/PagesView.tsx',
  'components/PanePicker.tsx',
  'components/PaneSearch.tsx',
  'components/PaneTitleBar.tsx',
  'components/PaneWidget.tsx',
  'components/PopupDialog.tsx',
  'components/ProcessOverlay.tsx',
  'components/ProgressCard.tsx',
  'components/RecentWindowLabel.tsx',
  'components/RecentWindowName.tsx',
  'components/RecentWindows.tsx',
  'components/ShaderLayerStack.tsx',
  'components/ShaderParameterFields.tsx',
  'components/ShaderWallpaper.tsx',
  'components/StateErrorBanner.tsx',
  'components/StatusBar.tsx',
  'components/SurfaceStatus.tsx',
  'components/SysStatBar.tsx',
  'components/SystemInfoPanel.tsx',
  'components/TailscaleButton.tsx',
  'components/TeamSettings.tsx',
  'components/TerminalPane.tsx',
  'components/TerminalViewport.tsx',
  'components/ToastLayer.tsx',
  'components/VscodeSurface.tsx',
  'components/WhichKey.tsx',
  'components/WindowControls.tsx',
  'components/files/',
  'components/PaneItems.tsx',
  'components/phone/',
  'components/processes/',
  'components/tasks/',
  'hooks/useOnePane.ts',
];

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
];

/** These define the tokens. */
const DEFINITIONS = new Set(['ui/color.ts', 'ui/tokens.ts', 'ui/theme.css']);

const frontend = path.dirname(import.meta.dir);
const src = path.join(frontend, 'src');

export type Zone = 'app' | 'ui' | 'migrated';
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
  if (zone === 'app') return null;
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
  if (zone === 'migrated' && isClass && appearance)
    return 'appearance belongs in src/ui/; use a component or add a variant';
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
  const strict = zone !== 'app';
  const report = (at: number, text: string, rule: string) =>
    problems.push({ line: source.slice(0, at).split('\n').length, text, rule });
  const read = (node: SyntaxNode) => source.slice(node.from, node.to);
  const enclosing = (node: SyntaxNode, name: string) => {
    for (let parent = node.parent; parent; parent = parent.parent) if (parent.name === name) return parent;
    return null;
  };

  function checkImport(node: SyntaxNode, from: string) {
    if (zone !== 'ui' && /^@base-ui\//.test(from)) report(node.from, from, 'only src/ui/ imports Base UI');
    if (strict && /^@astryxdesign\//.test(from)) report(node.from, from, 'no Astryx here');
  }

  /** In `style={{ … }}`, or a variable declared as `CSSProperties`. */
  function isInStyle(node: SyntaxNode): boolean {
    const attribute = enclosing(node, 'JSXAttribute');
    if (attribute) return read(attribute.firstChild!) === 'style';
    const type = enclosing(node, 'VariableDeclaration')?.getChild('TypeAnnotation');
    return !!type && /\bCSSProperties\b/.test(read(type));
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
    const value = read(literal)
      .replace(/^['"`]|['"`]$/g, '')
      .replace(/\$\{[^}]*\}/g, '');
    const isNumber = !/^(String|TemplateString)$/.test(literal.name);
    const name = kebab(key);
    // React adds `px` to a number.
    const isLength = isNumber && !APPEARANCE.test(name) && !UNITLESS.test(key);
    if (isLength ? hasNonzero(value, NUMBER) : isArbitrary(name, value))
      report(literal.from, `${key}: ${value}`, 'style is for measured values; use a class');
  }

  function checkText(node: SyntaxNode, from: number, to: number) {
    const text = source.slice(from, to);
    const attribute = enclosing(node, 'JSXAttribute');
    const name = attribute?.firstChild ? read(attribute.firstChild) : null;
    if (strict) {
      if (/(^|[\s.])astryx-/.test(text)) report(from, text.trim(), 'no Astryx here');
      if (/^(fill|stroke|stopColor|floodColor)$/.test(name ?? '') && NAMED_COLOR.test(text))
        report(from, text, ARBITRARY);
      // Classes are checked below, as Tailwind reads them.
      for (const word of text.split(/\s+/)) if (COLOR.test(word) && !propertiesOf(word)) report(from, word, ARBITRARY);
    }
    if (name && !/class(name)?$/i.test(name)) return;
    const words = [...text.matchAll(/\S+/g)];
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
        if (strict && isInStyle(node)) checkStyle(node);
        return;
      }
      if (!/^(String|TemplateString|JSXAttributeValue)$/.test(node.name)) return;
      const parent = node.parent!;
      if (/^(Import|Export)Declaration$/.test(parent.name) || /^import\s*\(/.test(read(parent))) {
        checkImport(node, read(node).slice(1, -1));
        return;
      }
      if (parent.name === 'LiteralType') return;
      if (strict && isInStyle(node)) checkStyle(node);
      // The text between `${…}`, whose own strings come later.
      let from = node.from + 1;
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.name !== 'Interpolation') continue;
        checkText(node, from, child.from);
        from = child.to;
      }
      checkText(node, from, node.to - 1);
    },
  });
  return problems;
}

export function checkStyles(source: string, zone: Zone): Problem[] {
  if (zone === 'app') return [];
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
    if (end === '{') {
      // Selectors and conditions, which can't read variables.
      if (/\.astryx-/.test(text)) report(at, text, 'no Astryx here');
    } else if (text.startsWith('@apply')) {
      for (const { 0: word, index: offset } of text.matchAll(/(?<=\s)\S+/g)) {
        const why = checkClass(word, zone, true);
        if (why) report(at + offset, word, why);
      }
    } else if (!text.startsWith('@')) {
      const [, property, value] = /^([\w-]+)\s*:([\s\S]*)$/.exec(text) ?? [];
      if (property && isArbitrary(property, value.trim())) report(at, text, ARBITRARY);
    }
  }
  return problems;
}

function zoneOf(file: string): Zone {
  if (file.startsWith('ui/')) return 'ui';
  return MIGRATED.some((entry) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry)) ? 'migrated' : 'app';
}

function run(): string[] {
  const output: string[] = [];
  const unused = new Set(EXCEPTIONS);
  for (const entry of MIGRATED)
    if (!existsSync(path.join(src, entry))) output.push(`scripts/lint-ui.ts: no src/${entry} (MIGRATED)`);
  const files = (readdirSync(src, { recursive: true }) as string[])
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => /\.(tsx?|css)$/.test(file) && !file.startsWith('generated/') && !DEFINITIONS.has(file));
  for (const file of files.sort()) {
    const source = readFileSync(path.join(src, file), 'utf8');
    const check = file.endsWith('.css') ? checkStyles : checkSource;
    for (const { line, text, rule } of check(source, zoneOf(file))) {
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
