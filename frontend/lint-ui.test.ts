import { describe, expect, test } from 'bun:test';
import { checkSource, checkStyles, type Zone } from './scripts/lint-ui';
import { cn } from './src/ui/cn';

const reported = (source: string, zone: Zone) => checkSource(source, zone).map(({ text }) => text);
const classes = (names: string, zone: Zone) => reported(`<div className="${names}" />`, zone);

describe('the design system check', () => {
  test('keeps Base UI in src/ui/, and Astryx out of it and of migrated screens', () => {
    const base = "import { Menu } from '@base-ui/react/menu';";
    const astryx = "import { Button } from '@astryxdesign/core/Button';\nconst row = '.astryx-list-item';";
    expect(reported(base, 'app')).toEqual(['@base-ui/react/menu']);
    expect(reported("const menu = import('@base-ui/react/menu');", 'migrated')).toEqual(['@base-ui/react/menu']);
    expect(reported("export { Menu } from '@base-ui/react/menu';", 'app')).toEqual(['@base-ui/react/menu']);
    expect(reported(base, 'ui')).toEqual([]);
    expect(reported(astryx, 'app')).toEqual([]);
    for (const zone of ['ui', 'migrated'] as const)
      expect(reported(astryx, zone)).toEqual(['@astryxdesign/core/Button', '.astryx-list-item']);
  });

  test("finds Tailwind's own colors, sizes, and radii everywhere", () => {
    const own = 'text-red-500 hover:bg-black rounded-2xl rounded text-6xl font-light shadow-2xl';
    for (const zone of ['app', 'ui', 'migrated'] as const) expect(classes(own, zone)).toEqual(own.split(' '));
    // Words outside classes, and the text beside them.
    expect(reported('<Icon variant="rounded" label="shadow">rounded</Icon>', 'app')).toEqual([]);
  });

  test('takes only tokens in src/ui/', () => {
    const arbitrary =
      'text-[13px] bg-[#fff] bg-[red] w-[20rem] leading-[1.3] rounded-[3px] bg-accent-bg/20 text-sm/6 duration-150 ' +
      'hover:bg-[rgb(0_0_0/10%)] [gap:3px] max-w-[calc(100%-12px)]';
    expect(classes(arbitrary, 'ui')).toEqual(arbitrary.split(' '));
    expect(classes(arbitrary, 'app')).toEqual([]);
    const fine =
      'type-label text-secondary bg-neutral hover:bg-overlay-hover rounded-md h-control-md p-2 w-1/2 size-[1em] ' +
      'max-h-(--available-height) max-w-[min(100%,80vw)] grid-cols-[auto_1fr] rounded-[inherit] [&>svg]:size-4 ' +
      'data-[state=open]:rotate-90 duration-fast ease-standard hover:veil-hover active:veil-error-pressed focus-ring on-selected group/row';
    expect(classes(fine, 'ui')).toEqual([]);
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

  test('finds colors in other strings, and literals in styles', () => {
    expect(reported('<path fill="#a1b2c3" stroke="currentColor" />', 'ui')).toEqual(['#a1b2c3']);
    expect(reported("const shade = 'oklch(0.5 0.1 20)';", 'ui')).toEqual(['oklch(0.5']);
    const style =
      "<p style={{ width, top: y + offset, left: 12, padding: '3px 0', color: 'red', zIndex: 2, height: '100%', '--x': 3 }} />";
    expect(reported(style, 'ui')).toEqual(['left: 12', 'padding: 3px 0', 'color: red']);
    expect(reported(style, 'app')).toEqual([]);
  });

  test('leaves appearance to src/ui/ in migrated screens', () => {
    const look = 'bg-surface text-secondary border border-border rounded-md type-label font-medium shadow-sm';
    const layout = 'flex min-w-0 gap-2 p-3 truncate max-md:hidden absolute inset-0 text-start btm-mono';
    expect(classes(`${layout} ${look}`, 'migrated')).toEqual(look.split(' '));
    expect(classes(look, 'ui')).toEqual([]);
    expect(reported("const row = 'flex bg-muted';", 'migrated')).toEqual(['bg-muted']);
    // A variant's name, not a class.
    expect(reported("<Button variant={on ? 'outline' : 'underline'} />", 'migrated')).toEqual([]);
  });

  test('checks the stylesheets of src/ui/', () => {
    const css =
      '/* #fff */\n.a {\n  color: #fff;\n  gap: 3px;\n  margin: 0px var(--spacing-1);\n}\n@media (width < 640px) {\n}';
    expect(checkStyles(css, 'ui').map(({ line }) => line)).toEqual([3, 4]);
    expect(checkStyles(css, 'app')).toEqual([]);
  });
});

describe('cn', () => {
  test('lets the last of two utilities for the same thing win', () => {
    expect(cn('inline-flex h-control-md p-2', false, 'hidden h-control-sm')).toBe('p-2 hidden h-control-sm');
    expect(cn('type-label text-secondary', 'type-supporting')).toBe('text-secondary type-supporting');
    expect(cn('text-2xs font-medium leading-tight', 'type-body')).toBe('type-body');
    expect(cn('text-2xs', 'text-primary', 'text-sm')).toBe('text-primary text-sm');
    expect(cn('duration-fast ease-standard', 'duration-layout ease-exit')).toBe('duration-layout ease-exit');
  });
});
