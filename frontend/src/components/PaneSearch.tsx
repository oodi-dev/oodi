import { useEffect, useState, type MouseEvent } from 'react';
import type { SearchState } from '@wterm/dom';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { Card } from '@astryxdesign/core/Card';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { chromePalette } from '../lib/chrome-colors';
import { withAlpha } from '../ui/color';
import { plainTextInput } from '../lib/touch';
import type { PaneTerminal } from '../lib/paneTerminal';
import type { Theme } from '../state/types';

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
      padding={1}
      elevation="high"
      className="absolute right-2 z-5 w-88 max-w-[calc(100%-1rem)]"
      style={{ top: belowCorner ? '1.5rem' : '0.5rem' }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
      }}
    >
      <HStack gap={1} vAlign="center" wrap="wrap" className="@container">
        <TextInput
          ref={plainTextInput}
          label="Search scrollback"
          isLabelHidden
          size="sm"
          placeholder="Search"
          hasAutoFocus
          autoComplete="off"
          value={query}
          onChange={(value) => setQuery(value.slice(0, MAX_SEARCH_LENGTH))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') step(e.shiftKey ? 1 : -1);
          }}
          containerClassName="min-w-0 flex-1 @max-[15rem]:basis-full"
        />
        <Text size="sm" color="secondary" textWrap="nowrap" className="min-w-[4.5em] text-end tabular-nums">
          {query && state ? (state.count ? `${state.activeIndex + 1}/${state.count}` : 'no match') : ''}
        </Text>
        <IconButton
          label="Older match"
          tooltip="Older match (Enter)"
          icon={<ChevronUp />}
          variant="ghost"
          size="sm"
          onMouseDown={keepFocus}
          onClick={() => step(-1)}
        />
        <IconButton
          label="Newer match"
          tooltip="Newer match (Shift+Enter)"
          icon={<ChevronDown />}
          variant="ghost"
          size="sm"
          onMouseDown={keepFocus}
          onClick={() => step(1)}
        />
        <IconButton
          label="Close search"
          tooltip="Close search (Esc)"
          icon={<X />}
          variant="ghost"
          size="sm"
          onClick={close}
        />
      </HStack>
    </Card>
  );
}
