import { watchTextSize } from '../textScale';
import { memo, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_COLOR_SCHEMES, colorSchemeLabel } from '../../lib/colorSchemeLabel';
import { guardModals } from '../../lib/modalGuard';
import { CONFIG_DEFAULTS } from '../../state/configDefaults';
import { createTokens, terminalColorMode, tokenStyleSheet, TOUCH_MEDIA, TOUCH_TOKENS, type Tokens } from '../tokens';
import { dismissLayers } from '../layers';
import { themeChanged } from '../themeChange';
import { useMediaQuery } from '../useMediaQuery';
import { parseScheme } from './contrast';
import { Colors, Type, Spacing, Radius } from './scales';
import '../../fonts.css';
import '@fontsource-variable/geist';
import './gallery.css';

// Besides the bundled ones, muted schemes whose colors need adjusting to read.
const files = import.meta.glob<string>(['../../../../extras/colors/*.yml', '../../../test-fixtures/colors/*.yml'], {
  eager: true,
  query: '?raw',
  import: 'default',
});
const schemes = Object.fromEntries(
  Object.entries(files).map(([path, source]) => [colorSchemeLabel(path), parseScheme(source)]),
);
const examples = import.meta.glob<ComponentType>('./*.gallery.tsx', { eager: true, import: 'default' });
const scales = new Map(Object.entries({ Colors, Type, Spacing, Radius }));
const components = new Map<string, ComponentType>();
for (const [path, component] of Object.entries(examples)) {
  const name = path.slice(2, -'.gallery.tsx'.length);
  // A component can share a token page's name. Filenames cannot contain a slash.
  components.set(scales.has(name) ? `Component / ${name}` : name, component);
}

const groups = new Map<string, string[]>([
  ['Tokens', [...scales.keys()]],
  ['Typography', ['Text', 'Heading', 'Link', 'Code', 'KeyCap', 'KeyHint', 'ViewerHints', 'Timestamp']],
  ['Actions', ['Button', 'IconButton', 'CopyButton', 'SegmentedControl', 'JumpToLatest']],
  [
    'Forms',
    [
      'States',
      'FormSection',
      'TextInput',
      'TextArea',
      'CompositionInput',
      'NumberInput',
      'Checkbox',
      'Switch',
      'Slider',
      'Selector',
    ],
  ],
  ['Navigation', ['DotDisplay', 'Breadcrumbs', 'Tabs', 'TabStrip', 'SideNav', 'SectionNav', 'Stepper']],
  ['Overlays', ['Dialog', 'ConfirmDialog', 'Palette', 'Popover', 'Menu', 'ContextMenu', 'Tooltip', 'InfoTip']],
  [
    'Feedback',
    [
      'Banner',
      'Toast',
      'EmptyState',
      'ProblemCard',
      'Spinner',
      'LoadingText',
      'ProgressBar',
      'EpicProgress',
      'TaskProgress',
      'StateDot',
      'StatusIcon',
    ],
  ],
  [
    'Data',
    [
      'Badge',
      'Avatar',
      'HueIcon',
      'ColorSwatch',
      'Token',
      'MetadataList',
      'Meter',
      'Timeline',
      'RunningTotalChart',
      'UsageBar',
      'HistoryPlot',
      'StatPlot',
      'Table',
      'ListRow',
      'AgentRow',
    ],
  ],
  ['Content', ['MarkdownBody', 'Document', 'CodeBlock', 'NumberedCode', 'Diff', 'Viewer', 'Thumbnail', 'QrCode']],
  ['Chat', ['Composer', 'Message', 'MessageList', 'ToolCalls', 'RequestCard', 'RequestPage']],
  [
    'Layout',
    ['AppShell', 'Screen', 'CenteredPage', 'Bar', 'Card', 'Collapsible', 'Cover', 'Divider', 'ScrollArea', 'Caret'],
  ],
]);
// A removed or renamed file should never break the rest of the catalog.
for (const [label, names] of groups) {
  const available = names.filter((name) => scales.has(name) || components.has(name));
  if (available.length) groups.set(label, available);
  else groups.delete(label);
}
const grouped = new Set([...groups.values()].flat());
const other = [...components.keys()].filter((name) => !grouped.has(name));
if (other.length) groups.set('Other', other);

const shell = location.search === '?preview' && window.frameElement ? parent : window;

function selection() {
  const params = new URLSearchParams(shell.location.search);
  const entry = params.get('entry') ?? '';
  const scheme = params.get('scheme') ?? '';
  return {
    entry: scales.has(entry) || components.has(entry) ? entry : 'Colors',
    scheme: Object.keys(schemes).includes(scheme) ? scheme : DEFAULT_COLOR_SCHEMES.dark,
    phone: params.get('phone') === '1',
  };
}

function href({ entry, scheme, phone }: ReturnType<typeof selection>) {
  const params = new URLSearchParams({ entry, scheme });
  if (phone) params.set('phone', '1');
  return '/gallery.html?' + params;
}

function Jump({ entry, label, className }: { entry: string; label: string; className: string }) {
  const url = href({ ...selection(), entry });
  return (
    <a
      href={url}
      target="_parent"
      className={className}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (shell.location.pathname + shell.location.search !== url) shell.history.pushState(null, '', url);
        shell.dispatchEvent(new Event('gallery-jump'));
      }}
    >
      {label}
    </a>
  );
}

type Place = { entry: string; fraction: number };

// Scroll positions round to pixels, while section edges can be fractional.
function place(sections: NodeListOf<HTMLElement>): Place | undefined {
  let start = 0;
  let end = sections.length;
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    if (sections[mid].getBoundingClientRect().bottom <= 1) start = mid + 1;
    else end = mid;
  }
  const section = sections[start];
  if (!section) return;
  const { top, height } = section.getBoundingClientRect();
  return { entry: section.id, fraction: top >= -1 ? 0 : -top / height };
}

function restore({ entry, fraction }: Place) {
  const rect = document.getElementById(entry)!.getBoundingClientRect();
  window.scrollBy(0, rect.top + fraction * rect.height);
}

function Shell() {
  const frame = useRef<HTMLIFrameElement>(null);
  const [settings, setSettings] = useState(selection);
  const { scheme, phone } = settings;
  const [position, setPosition] = useState({ entry: settings.entry, fraction: 0, jump: 0 });
  useLayoutEffect(() => {
    history.scrollRestoration = 'manual';
    const navigate = () => {
      const next = selection();
      setSettings(next);
      setPosition(({ jump }) => ({ entry: next.entry, fraction: 0, jump: jump + 1 }));
    };
    window.addEventListener('popstate', navigate);
    window.addEventListener('gallery-jump', navigate);
    return () => {
      window.removeEventListener('popstate', navigate);
      window.removeEventListener('gallery-jump', navigate);
    };
  }, []);
  function update(change: Partial<typeof settings>) {
    // The toolbar can be used before the preview finishes loading.
    const sections = frame.current!.contentDocument!.querySelectorAll<HTMLElement>('[data-entry]');
    const here = place(sections) ?? position;
    const next = { ...settings, ...change, entry: here.entry };
    history.replaceState(null, '', href(next));
    setSettings(next);
    setPosition({ ...here, jump: 0 });
  }

  const select = 'focus-ring min-w-0 max-sm:w-full h-control-lg rounded-md bg-body border border-border-strong px-2';

  return (
    <div className="flex h-dvh flex-col bg-muted">
      <Theme scheme={scheme} tokens={tokensFor(scheme, false)} />
      <header className="border-b border-border bg-surface">
        <div className="flex flex-wrap items-center gap-2 px-2 pt-2 sm:px-4">
          <h1 className="mr-auto type-large max-sm:sr-only">Component gallery</h1>
          <label className="flex min-w-0 max-sm:flex-1 items-center gap-2 type-label">
            <span className="max-sm:sr-only">Scheme</span>
            <select className={select} value={scheme} onChange={(event) => update({ scheme: event.target.value })}>
              {Object.keys(schemes).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            aria-pressed={phone}
            onClick={() => update({ phone: !phone })}
            className="focus-ring h-control-lg rounded-md border border-border-strong px-3 type-label hover:veil-hover active:veil-pressed aria-pressed:bg-accent-bg aria-pressed:text-on-accent"
          >
            Phone width
          </button>
        </div>
        <nav aria-label="Gallery sections" className="flex overflow-x-auto px-2">
          {[...groups].map(([label, names]) => (
            <Jump
              key={label}
              label={label}
              entry={names[0]}
              className="focus-ring-inset shrink-0 rounded-md px-2 py-2 type-label text-secondary hover:veil-hover pointer-coarse:py-3"
            />
          ))}
        </nav>
      </header>
      <iframe
        title="Preview"
        className={phone ? 'mx-auto w-full max-w-sm min-h-0 flex-1 shadow-lg' : 'w-full min-h-0 flex-1'}
        src="/gallery.html?preview"
        data-scheme={scheme}
        ref={frame}
        data-position={JSON.stringify(position)}
        data-phone={phone}
      />
    </div>
  );
}

function tokensFor(scheme: string, phone: boolean) {
  const { palette, base } = schemes[scheme];
  const tokens = createTokens({
    palette,
    scheme: base,
    fontFamily: CONFIG_DEFAULTS.terminal.fontFamily,
    animations: true,
  });
  tokens['--oodi-font-weight'] = String(CONFIG_DEFAULTS.terminal.fontWeight);
  return phone ? { ...tokens, ...TOUCH_TOKENS } : tokens;
}

function Theme({ scheme, tokens }: { scheme: string; tokens: Tokens }) {
  useLayoutEffect(watchTextSize, []);
  const mode = terminalColorMode(schemes[scheme].palette);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = mode;
  }, [mode]);
  const styleSheet = tokenStyleSheet(tokens, mode);
  useLayoutEffect(themeChanged, [styleSheet]);
  return <style>{styleSheet}</style>;
}

const Example = memo(function Example({ name }: { name: string }) {
  const Component = components.get(name)!;
  return <Component />;
});

type Position = Place & { jump: number };

function Preview({ scheme, phone, target }: { scheme: string; phone: boolean; target: Position }) {
  useLayoutEffect(() => {
    const sections = document.querySelectorAll<HTMLElement>('[data-entry]');
    let here: Place = target;
    let width = innerWidth;
    let restoredY: number | undefined;
    const align = () => {
      document.documentElement.dataset.aligning = '';
      restore(here);
      restoredY = scrollY;
    };
    align();
    let focus = 0;
    if (target.jump) {
      dismissLayers();
      // Let closing overlays return focus to their triggers first.
      focus = requestAnimationFrame(() => document.getElementById(target.entry)!.focus({ preventScroll: true }));
    }

    // A device resize can change both row wrapping and the touch type scale.
    const remember = () => {
      if (width !== innerWidth || scrollY === restoredY) return;
      delete document.documentElement.dataset.aligning;
      restoredY = undefined;
      here = place(sections) ?? here;
    };
    const resize = () => {
      if (width === innerWidth) return;
      width = innerWidth;
      align();
    };
    // Fonts and responsive examples can settle after layout. Stop following
    // the target as soon as the reader scrolls away.
    const observer = new ResizeObserver(() => {
      if (scrollY === restoredY) align();
    });
    observer.observe(document.body);
    window.addEventListener('scroll', remember);
    window.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(focus);
      delete document.documentElement.dataset.aligning;
      observer.disconnect();
      window.removeEventListener('scroll', remember);
      window.removeEventListener('resize', resize);
    };
  }, [target]);

  const touch = useMediaQuery(TOUCH_MEDIA);
  // CSS follows the real viewport. The scale also prints the resolved sizes.
  const tokens = tokensFor(scheme, phone);
  const samples = touch ? { ...tokens, ...TOUCH_TOKENS } : tokens;
  return (
    <main className="mx-auto max-w-5xl px-4 sm:px-8">
      <Theme scheme={scheme} tokens={tokens} />
      {[...groups].map(([label, names]) => (
        <div key={label}>
          {names.map((name, index) => {
            const Scale = scales.get(name);
            return (
              <section
                key={name}
                id={name}
                tabIndex={-1}
                data-entry={name}
                className="flex flex-col gap-5 border-t border-border py-6 focus-ring-inset"
              >
                {index === 0 && <h2 className="type-large text-accent">{label}</h2>}
                <h3 className="type-heading-1">
                  <Jump entry={name} label={name} className="focus-ring hover:underline" />
                </h3>
                {Scale ? <Scale tokens={samples} {...schemes[scheme]} /> : <Example name={name} />}
              </section>
            );
          })}
        </div>
      ))}
    </main>
  );
}

guardModals();
// Keep media queries, portals and dialogs inside the preview. Update in place
// so switching schemes keeps the current example and scroll position.
const root = createRoot(document.getElementById('root')!);
const frame = window.frameElement;
if (shell !== window && frame) {
  const preview = () => {
    const target: Position = JSON.parse(frame.getAttribute('data-position')!);
    root.render(
      <Preview
        scheme={frame.getAttribute('data-scheme')!}
        target={target}
        phone={frame.getAttribute('data-phone') === 'true'}
      />,
    );
  };
  preview();
  new MutationObserver(preview).observe(frame, { attributeFilter: ['data-position', 'data-scheme', 'data-phone'] });
} else {
  root.render(<Shell />);
}
