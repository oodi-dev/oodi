// The default iOS sizes of the text styles that oodi's steps follow.
const defaults = { caption2: 11, caption1: 12, footnote: 13, body: 17, title3: 20, title2: 22, title1: 28, title0: 34 };
const steps: Record<string, keyof typeof defaults> = {
  '2xs': 'caption2',
  xs: 'caption1',
  sm: 'footnote',
  base: 'body',
  lg: 'title3',
  xl: 'title2',
  '2xl': 'title1',
  '3xl': 'title1',
  '4xl': 'title0',
  '5xl': 'title0',
};
const names = Object.keys(steps);

/** Scale only root type tokens. Android exposes the reader's preference directly. */
export function scaledSize(name: string, value: string) {
  if (!name.startsWith('--font-size-')) return value;
  const step = name.slice('--font-size-'.length);
  if (!(step in steps)) return value;
  const next = names[names.indexOf(step) + 1];
  const scaled = `calc(${value} * var(--scale-${steps[step]}, env(preferred-text-scale, 1)))`;
  // Captions grow faster than headings at accessibility sizes.
  return next ? `min(${scaled}, var(--font-size-${next}))` : scaled;
}

/** WebKit exposes Dynamic Type through system fonts. Each style has its own curve. */
export function watchTextSize() {
  if (!CSS.supports('font', '-apple-system-body')) return;
  const probe = document.createElement('div');
  probe.dataset.textScale = 'body';
  probe.ariaHidden = 'true';
  probe.style.cssText =
    'position:fixed;inset:0 auto auto 0;width:1em;height:1em;overflow:hidden;visibility:hidden;font:-apple-system-body';
  const samples = Object.entries(defaults).map(([style, size]) => {
    const sample = document.createElement('span');
    sample.dataset.textScale = style;
    sample.style.font = `-apple-system-${style}`;
    probe.append(sample);
    return { sample, size, key: `--scale-${style}` };
  });
  document.body.append(probe);
  const root = document.documentElement.style;
  const read = () => {
    // macOS Safari also recognizes the keyword, with a fixed 13px font.
    const ios = parseFloat(getComputedStyle(probe).fontSize) >= 14;
    const scales = samples.map(({ sample, size }) => parseFloat(getComputedStyle(sample).fontSize) / size);
    samples.forEach(({ key }, i) => {
      if (ios) root.setProperty(key, String(scales[i]));
      else root.removeProperty(key);
    });
  };
  read();
  const observer = new ResizeObserver(read);
  observer.observe(probe);
  return () => {
    observer.disconnect();
    probe.remove();
    for (const { key } of samples) root.removeProperty(key);
  };
}
