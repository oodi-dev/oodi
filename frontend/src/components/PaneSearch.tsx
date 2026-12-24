import { useEffect, useState, type MouseEvent } from 'react';
import type { SearchState } from '@wterm/dom';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { chromePalette } from '../lib/chrome-colors';
import { withAlpha } from '../ui/color';
import type { PaneTerminal } from '../lib/paneTerminal';
import type { Theme } from '../state/types';
import { IconButton } from '../ui/Button';
import { Card } from '../ui/Card';
import { cn } from '../ui/cn';
import { TextInput } from '../ui/Field';
import { isComposing } from '../ui/keys';
import { Text } from '../ui/Text';

const MAX_SEARCH_LENGTH = 1024;

interface Props {
  belowCorner?: boolean;
  term: PaneTerminal;
  theme: Theme | null;
  onClose: () => void;
}

/**
 * Scrollback search for one pane (prefix + /). Enter or the up button jumps to
 * the next older match, Shift+Enter or the down button to a newer one.
 */
export function PaneSearch({ belowCorner, term, theme, onClose }: Props) {
  const c = chromePalette(theme);
  const [query, setQuery] = useState('');
  const [state, setState] = useState<SearchState | null>(null);

  useEffect(() => {
    term.onSearchChange(setState);
    return () => {
      term.onSearchChange(null);
      term.search('');
    };
  }, [term]);

  useEffect(() => {
    const yellow = theme?.yellow ?? c.warn;
    term.element.style.setProperty('--term-search-match', withAlpha(yellow, 0.3));
    term.element.style.setProperty('--term-search-active', withAlpha(yellow, 0.75));
    term.element.style.setProperty('--term-search-border', yellow);
  }, [term, theme, c.warn]);

  useEffect(() => term.search(query), [term, query]);

  const step = (delta: number) => {
    if (delta < 0) term.findPrevious();
    else term.findNext();
  };
  const close = () => {
    onClose();
    term.focus();
  };
  // Buttons leave focus in the input, which owns Enter and the key bar's keys.
  const keepFocus = (e: MouseEvent) => e.preventDefault();

  return (
    <Card
      data-pane-search
      elevation="lg"
      className={cn('absolute right-2 z-5 w-88 max-w-[calc(100%-(--spacing(4)))] p-1', belowCorner ? 'top-6' : 'top-2')}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' && !isComposing(e.nativeEvent)) close();
      }}
    >
      <div className="@container flex flex-wrap items-center gap-1">
        <TextInput
          label="Search scrollback"
          hideLabel
          size="sm"
          placeholder="Search"
          autoFocus
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          value={query}
          onChange={(value) => setQuery(value.slice(0, MAX_SEARCH_LENGTH))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isComposing(e.nativeEvent)) step(e.shiftKey ? 1 : -1);
          }}
          className="flex-1 @max-[15rem]:basis-full"
        />
        <Text variant="supporting" tabular className="min-w-[4.5em] text-end whitespace-nowrap">
          {query && state ? (state.count ? `${state.activeIndex + 1}/${state.count}` : 'no match') : ''}
        </Text>
        <IconButton
          label="Older match"
          shortcut="enter"
          icon={<ChevronUp />}
          size="sm"
          className="pointer-coarse:min-h-11"
          onMouseDown={keepFocus}
          onClick={() => step(-1)}
        />
        <IconButton
          label="Newer match"
          shortcut="shift+enter"
          icon={<ChevronDown />}
          size="sm"
          className="pointer-coarse:min-h-11"
          onMouseDown={keepFocus}
          onClick={() => step(1)}
        />
        <IconButton
          label="Close search"
          shortcut="esc"
          icon={<X />}
          size="sm"
          className="pointer-coarse:min-h-11"
          onClick={close}
        />
      </div>
    </Card>
  );
}
