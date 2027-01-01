import { useId, useLayoutEffect, useRef } from 'react';
import { KeyHint, type Hint } from './KeyHint';
import { ViewerPanel } from './Viewer';

export interface ViewerKeys {
  groups: Record<string, Hint[]>;
  /** First key of each hint, in priority order. */
  shortcuts: string[];
}

interface ViewerHintsProps {
  /** A flat list for short modes such as filtering, grouped keys otherwise. */
  hints: ViewerKeys | Hint[];
  close: Hint;
  expanded: boolean;
  onPress: (key: string) => void;
}

function shortRow({ groups, shortcuts }: ViewerKeys) {
  const available = Object.values(groups)
    .flat()
    .filter((hint) => !hint.disabled);
  return shortcuts.flatMap((key) => available.filter((hint) => hint.keys[0] === key));
}

/** Tab and arrows belong to the viewer, so page through help without moving focus. */
export function scrollViewerHints(event: KeyboardEvent, viewer: HTMLElement) {
  if (event.key !== 'PageDown' && event.key !== 'PageUp') return false;
  if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
  const help = viewer.querySelector<HTMLElement>('[data-viewer-keys]:not([hidden])');
  if (!help || help.scrollHeight <= help.clientHeight) return false;
  event.preventDefault();
  help.scrollBy({ top: help.clientHeight * (event.key === 'PageDown' ? 0.9 : -0.9) });
  return true;
}

/** Fit whole hints, leaving the disclosure and close buttons in place. */
export function ViewerHints({ hints, close, expanded, onPress, ...props }: ViewerHintsProps) {
  const id = useId();
  const left = useRef<HTMLDivElement>(null);
  const groups = Array.isArray(hints) ? null : hints.groups;
  const row = Array.isArray(hints) ? hints : shortRow(hints);
  const open = groups && expanded;

  useLayoutEffect(() => {
    const strip = left.current!;
    const items = Array.from(strip.children);
    const fit = () => {
      const end = strip.getBoundingClientRect().right - parseFloat(getComputedStyle(strip).paddingRight);
      for (const item of items) item.classList.toggle('invisible', item.getBoundingClientRect().right > end);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(strip);
    for (const item of items) observer.observe(item);
    return () => observer.disconnect();
  }, [row.map((hint) => hint.keys.join()).join(' ')]);

  return (
    <>
      <div
        data-viewer-keys
        id={id}
        role="group"
        aria-label="All keys"
        hidden={!open}
        className="min-h-0 max-h-[45%] shrink-0 overflow-y-auto overscroll-contain"
      >
        {open && (
          <ViewerPanel edge="top" plain className="flex flex-wrap gap-x-6 gap-y-3 px-3 py-2">
            {Object.entries(groups).map(
              ([title, group]) =>
                group.length > 0 && (
                  <section key={title} aria-label={title} className="flex flex-auto flex-col items-start">
                    <h3 className="mb-1 type-label text-primary">{title}</h3>
                    {group.map((hint) => (
                      <KeyHint key={hint.keys.join()} {...hint} onPress={onPress} />
                    ))}
                  </section>
                ),
            )}
          </ViewerPanel>
        )}
      </div>
      <ViewerPanel {...props} plain edge="top" className="flex flex-none items-center gap-4.5 px-3 py-1">
        <div
          ref={left}
          className="flex min-w-0 flex-1 items-center gap-4.5 overflow-clip pointer-fine:-mx-1 pointer-fine:px-1"
        >
          {row.map((hint) => (
            <div key={hint.keys.join()} className="shrink-0">
              <KeyHint {...hint} onPress={onPress} />
            </div>
          ))}
        </div>
        {groups && <KeyHint keys={['?']} label="all keys" expanded={expanded} controls={id} onPress={onPress} />}
        <KeyHint {...close} onPress={onPress} />
      </ViewerPanel>
    </>
  );
}
