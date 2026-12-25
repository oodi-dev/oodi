import { describe, expect, test } from 'bun:test';
import { checkSource, checkStyles, type Zone } from './scripts/lint-ui';
import { cn } from './src/ui/cn';

const reported = (source: string, zone: Zone) => checkSource(source, zone).map(({ text }) => text);
const classes = (names: string, zone: Zone) => reported(`<div className="${names}" />`, zone);

describe('the design system check', () => {
  test('keeps Base UI in src/ui/', () => {
    const base = "import { Menu } from '@base-ui/react/menu';";
    expect(reported(base, 'app')).toEqual(['@base-ui/react/menu']);
    expect(reported("const menu = import('@base-ui/react/menu');", 'app')).toEqual(['@base-ui/react/menu']);
    expect(reported("export { Menu } from '@base-ui/react/menu';", 'app')).toEqual(['@base-ui/react/menu']);
    expect(reported(base, 'ui')).toEqual([]);
  });

  test("finds Tailwind's own colors, sizes, and radii everywhere", () => {
    const own = 'text-red-500 hover:bg-black rounded-2xl rounded text-6xl font-light shadow-2xl';
    for (const zone of ['app', 'ui'] as const) expect(classes(own, zone)).toEqual(own.split(' '));
    // Words outside classes, and the text beside them.
    expect(reported('<Icon variant="rounded" label="shadow">rounded</Icon>', 'app')).toEqual([]);
  });

  test('takes only tokens in src/ui/', () => {
    const arbitrary =
      'text-[13px] bg-[#fff] bg-[red] w-[20rem] leading-[1.3] rounded-[3px] bg-accent-bg/20 text-sm/6 duration-150 ' +
      'hover:bg-[rgb(0_0_0/10%)] [gap:3px] max-w-[calc(100%-12px)]';
    expect(classes(arbitrary, 'ui')).toEqual(arbitrary.split(' '));
    expect(classes(arbitrary, 'app')).toEqual(arbitrary.split(' '));
    const fine =
      'type-label text-secondary bg-neutral hover:bg-overlay-hover rounded-md h-control-md p-2 w-1/2 size-[1em] ' +
      'max-h-(--available-height) max-w-[min(100%,80vw)] grid-cols-[auto_1fr] rounded-[inherit] [&>svg]:size-4 ' +
      'data-[state=open]:rotate-90 duration-fast ease-standard hover:veil-hover active:veil-error-pressed focus-ring on-selected group/row';
    expect(classes(fine, 'ui')).toEqual([]);
  });

  test('takes only tokens for a property of its own', () => {
    const own =
      '[color:red] [background:blue] [border-top:1px_solid_var(--color-border)] [font-family:Arial] [font-weight:600]';
    for (const zone of ['ui', 'app'] as const) expect(classes(own, zone)).toEqual(own.split(' '));
    expect(classes('[color:var(--color-text-primary)] [border-radius:inherit] [grid-area:main]', 'ui')).toEqual([]);
    expect(classes('text-[color:var(--x,red)]', 'ui')).toEqual(['text-[color:var(--x,red)]']);
  });

  test('tells words from the classes Tailwind lost', () => {
    expect(reported('const message = "A rounded corner casts a shadow";', 'app')).toEqual([]);
    expect(reported("const row = cn('rounded', on && 'shadow');", 'app')).toEqual(['rounded', 'shadow']);
    expect(reported("const row = 'flex rounded';", 'app')).toEqual(['rounded']);
    expect(reported("const tone = 'text-red-500';", 'app')).toEqual(['text-red-500']);
  });

  test('reads classes wherever they are written', () => {
    expect(reported("const row = cva('p-[3px]', { variants: { size: { sm: 'gap-[3px]' } } });", 'ui')).toEqual([
      'p-[3px]',
      'gap-[3px]',
    ]);
    expect(reported("<p className={`m-[3px] ${on ? 'p-[3px]' : ''} gap-[3px]`} />", 'ui')).toEqual([
      'm-[3px]',
      'gap-[3px]',
      'p-[3px]',
    ]);
    expect(checkSource("// p-[3px]\n\nconst row = 'flex p-[3px]';", 'ui')).toMatchObject([
      { line: 3, text: 'p-[3px]' },
    ]);
  });

  test('checks classes and styles in prop objects and DOM assignments', () => {
    const props = "const props = { className: on ? 'opacity-0' : '', style: { padding: 3 }, label: 'shadow' };";
    expect(reported(props + '<div {...props} />', 'app')).toEqual(['opacity-0', 'padding: 3']);
    expect(reported("<X item={{ 'className': 'bg-body', style: { color: 'red' } }} />", 'app')).toEqual([
      'bg-body',
      'color: red',
    ]);
    expect(reported("el.className = 'text-primary';", 'app')).toEqual(['text-primary']);
    expect(reported('const size = { width: 12 } satisfies React.CSSProperties;', 'ui')).toEqual(['width: 12']);
    expect(reported('const size = { width: 12 } as CSSProperties;', 'ui')).toEqual(['width: 12']);
  });

  test('finds colors in other strings, and literals in styles', () => {
    expect(reported('<path fill="#a1b2c3" stroke="currentColor" />', 'ui')).toEqual(['#a1b2c3']);
    expect(reported("const shade = 'oklch(0.5 0.1 20)';", 'ui')).toEqual(['oklch(0.5 0.1 20)']);
    const style =
      "<p style={{ width, top: y + offset, left: 12, padding: '3px 0', color: 'red', zIndex: 2, height: '100%', '--x': 3 }} />";
    expect(reported(style, 'ui')).toEqual(['left: 12', 'padding: 3px 0', 'color: red']);
    expect(reported(style, 'app')).toEqual(['left: 12', 'padding: 3px 0', 'color: red']);
  });

  test('distinguishes color functions with the same first word, including interpolations', () => {
    const mix = 'color-mix(in srgb, var(--btm-editor-fg) 12%, transparent)';
    const other = 'color-mix(in srgb, red 50%, blue)';
    const dynamic = 'color-mix(in srgb, ${color} ${alpha * 100}%, transparent)';
    for (const color of [mix, other, dynamic]) {
      expect(reported(`const shade = \`${color}\`;`, 'app')).toEqual([color]);
    }
    expect(reported('<div style={{ color: `' + dynamic + '` }} />', 'app')).toEqual(['color: ' + dynamic]);
  });

  test('follows a style to its branches, but not into calculations', () => {
    const style =
      '<p style={{ fontSize: large ? 17 : 12, color: warn ? "red" : "blue", marginLeft: -14, top: (y ?? 3), ' +
      'opacity: on ? 1 : 0.5, gap: size === 12 ? a : b, left: x - 12, width: Math.max(80, w), height: `${h}px`, ' +
      'borderRadius: `${r}px`, right: on ? "auto" : 0 }} />';
    const found = [
      'fontSize: 17',
      'fontSize: 12',
      'color: red',
      'color: blue',
      'marginLeft: -14',
      'top: 3',
      'opacity: 0.5',
    ];
    for (const zone of ['ui', 'app'] as const) expect(reported(style, zone)).toEqual(found);
  });

  test('knows styles by their type, and colors of SVG shapes', () => {
    expect(reported("const row: CSSProperties = { color: 'red', padding: 12, width };", 'ui')).toEqual([
      'color: red',
      'padding: 12',
    ]);
    expect(reported('const size: Size = { width: 12 };', 'ui')).toEqual([]);
    expect(reported('<path fill="red" stroke="none" />', 'ui')).toEqual(['red']);
    // A hue's name on a component.
    expect(reported('<Badge color="red" />', 'ui')).toEqual([]);
  });

  test('counts rings, shadows, and gradients as appearance', () => {
    const look = 'ring-accent shadow-accent from-accent inset-ring-accent';
    expect(classes(look, 'ui')).toEqual([]);
    expect(classes(look, 'app')).toEqual(look.split(' '));
    const own = 'ring-accent/20 from-[red] shadow-[0_0_3px_red]';
    expect(classes(own, 'ui')).toEqual(own.split(' '));
    expect(classes('sr-only focus:not-sr-only', 'app')).toEqual([]);
  });

  test('counts text colors for a tint as appearance', () => {
    expect(classes('on-selected on-neutral', 'ui')).toEqual([]);
    expect(classes('on-selected on-neutral', 'app')).toEqual(['on-selected', 'on-neutral']);
  });

  test('leaves appearance to src/ui/ on every screen', () => {
    const look = 'bg-surface text-secondary border border-border rounded-md type-label font-medium shadow-sm';
    const layout = 'flex min-w-0 gap-2 p-3 truncate max-md:hidden absolute inset-0 text-start btm-mono';
    expect(classes(`${layout} ${look}`, 'app')).toEqual(look.split(' '));
    expect(classes(look, 'ui')).toEqual([]);
    expect(reported("const row = 'flex bg-muted';", 'app')).toEqual(['bg-muted']);
    // A variant's name, not a class.
    expect(reported("<Button variant={on ? 'outline' : 'underline'} />", 'app')).toEqual([]);
  });

  test('checks stylesheets everywhere', () => {
    const css =
      '/* #fff */\n.a {\n  color: #fff;\n  gap: 3px;\n  margin: 0px var(--spacing-1);\n}\n@media (width < 640px) {\n}';
    expect(checkStyles(css, 'ui').map(({ line }) => line)).toEqual([3, 4]);
    expect(checkStyles(css, 'app').map(({ line }) => line)).toEqual([3, 4]);
  });

  test('reads declarations and @apply on any line', () => {
    const found = (css: string) => checkStyles(css, 'ui').map(({ text }) => text);
    expect(found('.row { color: red }')).toEqual(['color: red']);
    expect(found('.a { gap: 3px; font-weight: 600 }\n.b{border:1px solid var(--color-border)}')).toHaveLength(3);
    expect(found('.row { @apply flex h-[13px] bg-[#abc] text-red-500; }')).toEqual([
      'h-[13px]',
      'bg-[#abc]',
      'text-red-500',
    ]);
    const fine = `
      .a:hover { outline: var(--focus-outline-width) solid var(--focus-outline-color); color: transparent }
      @container (width < 20rem) { .a { @apply p-2 text-secondary; content: "; color: red"; opacity: 0 } }
      @keyframes in { to { opacity: 1; translate: 0 -50% } }`;
    expect(found(fine)).toEqual([]);
  });

  test('keeps quoted values distinct when matching stylesheet exceptions', () => {
    const css = '.a { font-family: "Mono A"; } .b { font-family: "Sans B"; }';
    expect(checkStyles(css, 'app').map(({ text }) => text)).toEqual(['font-family: "Mono A"', 'font-family: "Sans B"']);
  });
});

describe('cn', () => {
  test('lets the last of two utilities for the same thing win', () => {
    expect(cn('inline-flex h-control-md p-2', false, 'hidden h-control-sm')).toBe('p-2 hidden h-control-sm');
    expect(cn('type-label text-secondary', 'type-supporting')).toBe('text-secondary type-supporting');
    expect(cn('text-2xs font-medium leading-tight', 'type-body')).toBe('type-body');
    expect(cn('text-2xs', 'text-primary', 'text-sm')).toBe('text-primary text-sm');
    expect(cn('duration-fast ease-standard', 'duration-layout ease-exit')).toBe('duration-layout ease-exit');
    expect(cn('focus-ring animate-turn', 'focus-ring-inset animate-attention')).toBe(
      'focus-ring-inset animate-attention',
    );
    expect(cn('focus-ring-field', 'focus-ring')).toBe('focus-ring');
    expect(cn('animate-turn', 'animate-none')).toBe('animate-none');
  });

  test('lets a tint replace another in the same state', () => {
    expect(cn('hover:veil-hover active:veil-pressed', 'hover:veil-error-hover')).toBe(
      'active:veil-pressed hover:veil-error-hover',
    );
    expect(cn('veil-error-hover', 'veil-pressed', 'veil-hover')).toBe('veil-hover');
    expect(cn('bg-neutral hover:veil-hover')).toBe('bg-neutral hover:veil-hover');
  });
});
