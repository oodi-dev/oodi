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
export const MIGRATED: string[] = [];

/** Allowed anyway: terminal and measured surfaces. `text` is what the check reports; say why. */
export const EXCEPTIONS: { file: string; text: string; why: string }[] = [];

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

/** What `src/ui/` decides for the screens. */
const APPEARANCE =
  /^(color|background(-color|-image)?|border(-\w+)*-(color|width|style|radius)|border(-width|-style)?|border-radius|box-shadow|fill|stroke|opacity|outline(-\w+)?|font(-\w+)*|line-height|letter-spacing|text-(decoration|transform|shadow)(-\w+)*)$/;

/** The properties a class sets, or null if it is none of Tailwind's. */
const properties = new Map<string, string[] | null>();
function propertiesOf(name: string): string[] | null {
  let found = properties.get(name);
  if (found === undefined) {
    const css = ours.candidatesToCss([name])[0];
    // Without the @property rules after it.
    const rule = css?.split('@property')[0];
    found = rule ? [...rule.matchAll(/^\s*(-?[a-z][\w-]*):/gm)].map(([, property]) => property) : null;
    properties.set(name, found);
  }
  return found;
}

// ── Values ───────────────────────────────────────────────────────────────────

const COLOR =
  /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;
/** An absolute length or time. Relative ones (`%`, `em`, `dvh`, `cqw`, `fr`) follow something. */
const SIZE = /(?<![\w.#-])[-+]?(?:\d*\.)?\d+(?:px|rem|pt|pc|in|cm|mm|ch|ex|ms|s)(?![\w-])/gi;
const hasSize = (value: string) => (value.match(SIZE) ?? []).some((size) => parseFloat(size) !== 0);
const KEYWORD = /^(inherit|initial|unset|none|transparent|currentcolor|auto|0)$/i;

const ARBITRARY = 'arbitrary value; use a token from src/ui/theme.css';

/** Why a class breaks the rules of `src/ui/`, if it does. */
function arbitrary(name: string, properties: string[]): string | null {
  const appearance = properties.some((property) => APPEARANCE.test(property));
  for (const candidate of ours.parseCandidate(name)) {
    if (candidate.kind === 'arbitrary') {
      if (COLOR.test(candidate.value) || hasSize(candidate.value)) return ARBITRARY;
      continue;
    }
    if (candidate.kind !== 'functional') continue;
    if (candidate.modifier && appearance) return 'opacity or line height of its own; use a token from src/ui/theme.css';
    if (candidate.value?.kind === 'arbitrary') {
      const { value } = candidate.value;
      const token = /^var\(--[\w-]+\)$/.test(value) || KEYWORD.test(value);
      if (appearance ? !token : COLOR.test(value) || hasSize(value)) return ARBITRARY;
    } else if (/^(duration|delay)$/.test(candidate.root) && /^\d/.test(candidate.value?.value ?? '')) {
      return 'time of its own; use duration-fast, -medium, or -layout';
    }
  }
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

  /** A literal in `style={{ … }}`, which is for measured values. */
  function checkStyle(node: SyntaxNode) {
    const property = node.parent;
    if (property?.name !== 'Property' || !property.firstChild || node.from === property.firstChild.from) return;
    const key = read(property.firstChild).replace(/['"]/g, '');
    if (key.startsWith('--')) return;
    const value = read(node).replace(/^['"`]|['"`]$/g, '');
    const token = /^var\(--[\w-]+\)$/.test(value) || KEYWORD.test(value);
    const literal = APPEARANCE.test(kebab(key))
      ? !token
      : node.name === 'Number'
        ? Number(value) !== 0 && !UNITLESS.test(key)
        : hasSize(value);
    if (literal) report(node.from, `${key}: ${value}`, 'style is for measured values; use a class');
  }

  function checkText(node: SyntaxNode, from: number, to: number) {
    const text = source.slice(from, to);
    const attribute = enclosing(node, 'JSXAttribute');
    const name = attribute?.firstChild ? read(attribute.firstChild) : null;
    if (strict) {
      if (/(^|[\s.])astryx-/.test(text)) report(from, text.trim(), 'no Astryx here');
      // Classes are checked below, as Tailwind reads them.
      for (const word of text.split(/\s+/)) if (COLOR.test(word) && !propertiesOf(word)) report(from, word, ARBITRARY);
    }
    if (name && !/class(name)?$/i.test(name)) return;
    const words = [...text.matchAll(/\S+/g)];
    let isClass = name !== null;
    for (let parent = node.parent; parent && !isClass; parent = parent.parent)
      isClass = parent.name === 'CallExpression' && /^(cn|clsx|cva)\b/.test(read(parent));
    isClass ||= words.length > 1 && words.every(([word]) => propertiesOf(word));
    for (const { 0: word, index } of words) {
      const found = propertiesOf(word);
      if (!found) {
        if (stock.candidatesToCss([word])[0])
          report(from + index, word, "Tailwind's own; use a token from src/ui/theme.css");
        continue;
      }
      if (!strict) continue;
      const why = arbitrary(word, found);
      if (why) report(from + index, word, why);
      else if (zone === 'migrated' && isClass && found.some((property) => APPEARANCE.test(property)))
        report(from + index, word, 'appearance belongs in src/ui/; use a component or add a variant');
    }
  }

  tsParser.parse(source).iterate({
    enter({ node }) {
      if (node.name === 'Number') {
        const attribute = strict && enclosing(node, 'JSXAttribute');
        if (attribute && read(attribute).startsWith('style')) checkStyle(node);
        return;
      }
      if (!/^(String|TemplateString|JSXAttributeValue)$/.test(node.name)) return;
      const parent = node.parent!;
      if (/^(Import|Export)Declaration$/.test(parent.name) || /^import\s*\(/.test(read(parent))) {
        checkImport(node, read(node).slice(1, -1));
        return;
      }
      if (parent.name === 'LiteralType') return;
      if (strict) {
        const attribute = enclosing(node, 'JSXAttribute');
        if (attribute && read(attribute).startsWith('style')) checkStyle(node);
      }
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
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  code.split('\n').forEach((line, i) => {
    const text = line.trim();
    if (/\.astryx-/.test(line)) problems.push({ line: i + 1, text, rule: 'no Astryx here' });
    // Media and container queries can't read variables.
    else if (!text.startsWith('@') && (COLOR.test(line) || hasSize(line)))
      problems.push({ line: i + 1, text, rule: ARBITRARY });
  });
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
