import { useEffect, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, CaseSensitive, Regex, Replace, ReplaceAll, TextSelect, WholeWord, X } from 'lucide-react';
import type { SearchPanelHandle } from '../lib/nativeEditor/searchPanel';
import { IconButton } from '../ui/Button';
import { TextInput } from '../ui/Field';
import { isComposing } from '../ui/keys';
import { Text } from '../ui/Text';

/** The native editor's find and replace panel, in CodeMirror's panel (`searchPanel`). */
export function EditorSearch({ handle }: { handle: SearchPanelHandle }) {
  const query = useSyncExternalStore(handle.subscribe, handle.query);

  const result = useSyncExternalStore(handle.subscribe, handle.result);
  // A count's width stays while the next one is pending, so Replace doesn't jump.
  const counting = useSyncExternalStore(handle.subscribe, handle.counting);
  const [width, setWidth] = useState(0);
  if (!counting && width !== result.length) setWidth(result.length);

  // CodeMirror focuses the `main-field` input when the panel is opened again.
  useEffect(() => {
    const input = handle.dom.querySelector<HTMLInputElement>('input[name=search]');
    input?.setAttribute('main-field', 'true');
    input?.focus();
    input?.select();
  }, [handle]);

  // The editor's panel keys first; Enter steps through matches or replaces,
  // and with Alt (Mod-Alt) selects or replaces them all.
  const keyDown = (field: 'search' | 'replace') => (e: KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(e.nativeEvent)) return;
    if (handle.key(e.nativeEvent)) {
      e.preventDefault();
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (field === 'search') {
      if (e.altKey) handle.selectAll();
      else if (e.shiftKey) handle.previous();
      else handle.next();
    } else if (e.altKey && (e.metaKey || e.ctrlKey)) handle.replaceAll();
    else handle.replace();
  };

  const invalid = query.search !== '' && !query.valid;
  return (
    <div className="btm-sans flex flex-col gap-1 p-1.5">
      <div className="flex items-center gap-1">
        <TextInput
          label="Find"
          hideLabel
          placeholder="Find"
          size="sm"
          mono
          name="search"
          value={query.search}
          onChange={(search) => handle.set({ search })}
          onKeyDown={keyDown('search')}
          error={invalid ? 'Not a valid regular expression' : null}
          errorInside
          className="flex-1"
        />
        <IconButton
          label="Match case"
          icon={<CaseSensitive />}
          size="sm"
          aria-pressed={query.caseSensitive}
          onClick={() => handle.set({ caseSensitive: !query.caseSensitive })}
        />
        <IconButton
          label="Match whole word"
          icon={<WholeWord />}
          size="sm"
          aria-pressed={query.wholeWord}
          onClick={() => handle.set({ wholeWord: !query.wholeWord })}
        />
        <IconButton
          label="Use regular expression"
          icon={<Regex />}
          size="sm"
          aria-pressed={query.regexp}
          onClick={() => handle.set({ regexp: !query.regexp })}
        />
        <IconButton
          label="Previous match"
          shortcut="shift+enter"
          icon={<ArrowUp />}
          size="sm"
          onClick={handle.previous}
        />
        <IconButton label="Next match" shortcut="enter" icon={<ArrowDown />} size="sm" onClick={handle.next} />
        <IconButton
          label="Select all matches"
          shortcut="alt+enter"
          icon={<TextSelect />}
          size="sm"
          onClick={handle.selectAll}
        />
        <IconButton label="Close" shortcut="esc" icon={<X />} size="sm" onClick={handle.close} />
      </div>
      <div className="flex items-center gap-1">
        <TextInput
          label="Replace"
          hideLabel
          placeholder="Replace"
          size="sm"
          mono
          name="replace"
          value={query.replace}
          onChange={(replace) => handle.set({ replace })}
          onKeyDown={keyDown('replace')}
          className="flex-1"
        />
        <Text
          variant="supporting"
          color="primary"
          tabular
          role="status"
          aria-label="Search results"
          aria-atomic="true"
          className="shrink-0 text-end whitespace-nowrap"
          style={{ minWidth: `${width}ch` }}
        >
          {result}
        </Text>
        <IconButton label="Replace" shortcut="enter" icon={<Replace />} size="sm" onClick={handle.replace} />
        <IconButton
          label="Replace all"
          shortcut="mod+alt+enter"
          icon={<ReplaceAll />}
          size="sm"
          onClick={handle.replaceAll}
        />
      </div>
    </div>
  );
}
