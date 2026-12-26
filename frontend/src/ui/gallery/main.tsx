import { watchTextSize } from '../textScale';
import { useLayoutEffect, useState, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_COLOR_SCHEMES, colorSchemeLabel } from '../../lib/colorSchemeLabel';
import { guardModals } from '../../lib/modalGuard';
import { CONFIG_DEFAULTS } from '../../state/configDefaults';
import { createTokens, terminalColorMode, tokenStyleSheet, TOUCH_MEDIA, TOUCH_TOKENS, type Tokens } from '../tokens';
import { parseScheme } from './contrast';
import { Colors, Type, Spacing, Radius } from './scales';
import '../../fonts.css';
import '@fontsource-variable/geist';
import './gallery.css';

const files = import.meta.glob<string>('../../../../extras/colors/*.yml', {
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

function initialSelection() {
  const params = new URLSearchParams(location.search);
  const entry = params.get('entry') ?? '';
  const scheme = params.get('scheme') ?? '';
  return {
    entry: scales.has(entry) || components.has(entry) ? entry : 'Colors',
    scheme: Object.keys(schemes).includes(scheme) ? scheme : DEFAULT_COLOR_SCHEMES.dark,
    phone: params.get('phone') === '1',
  };
}

function Shell() {
  const [selection, setSelection] = useState(initialSelection);
  const { scheme, entry, phone } = selection;
  function update(change: Partial<typeof selection>) {
    const next = { ...selection, ...change };
    const params = new URLSearchParams({ entry: next.entry, scheme: next.scheme });
    if (next.phone) params.set('phone', '1');
    history.replaceState(null, '', '?' + params);
    setSelection(next);
  }

  const select = 'focus-ring min-w-0 h-control-lg rounded-md bg-body border border-border-strong px-2';

  return (
    <div className="flex h-dvh flex-col bg-muted">
      <Theme scheme={scheme} tokens={tokensFor(scheme, false)} />
      <header className="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-3">
        <h1 className="mr-auto type-large">Component gallery</h1>
        <label className="flex min-w-0 items-center gap-2 type-label">
          Entry
          <select className={select} value={entry} onChange={(event) => update({ entry: event.target.value })}>
            <optgroup label="Tokens">
              {[...scales.keys()].map((name) => (
                <option key={name}>{name}</option>
              ))}
            </optgroup>
            {components.size > 0 && (
              <optgroup label="Components">
                {[...components.keys()].map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <label className="flex min-w-0 items-center gap-2 type-label">
          Scheme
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
      </header>
      <iframe
        title="Preview"
        className={phone ? 'mx-auto w-full max-w-sm min-h-0 flex-1 shadow-lg' : 'w-full min-h-0 flex-1'}
        src="/gallery.html?preview"
        data-scheme={scheme}
        data-entry={entry}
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
  return <style>{tokenStyleSheet(tokens, mode)}</style>;
}

function Preview({ scheme, entry, phone }: ReturnType<typeof initialSelection>) {
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [entry]);

  const tokens = tokensFor(scheme, phone);
  const Scale = scales.get(entry);
  const Example = components.get(entry)!;
  return (
    <main key={entry} className="mx-auto flex max-w-5xl flex-col gap-5 p-4 sm:p-8">
      <Theme scheme={scheme} tokens={tokens} />
      <h2 className="type-heading-1">{entry}</h2>
      {Scale ? <Scale tokens={tokens} {...schemes[scheme]} /> : <Example />}
    </main>
  );
}

guardModals();
// Keep media queries, portals and dialogs inside the preview. Update in place
// so switching schemes keeps the current example and scroll position.
const root = createRoot(document.getElementById('root')!);
const frame = window.frameElement;
if (location.search === '?preview' && frame) {
  const touch = window.matchMedia(TOUCH_MEDIA);
  const preview = () => {
    root.render(
      <Preview
        scheme={frame.getAttribute('data-scheme')!}
        entry={frame.getAttribute('data-entry')!}
        phone={touch.matches || frame.getAttribute('data-phone') === 'true'}
      />,
    );
  };
  preview();
  touch.addEventListener('change', preview);
  new MutationObserver(preview).observe(frame, { attributes: true });
} else {
  root.render(<Shell />);
}
