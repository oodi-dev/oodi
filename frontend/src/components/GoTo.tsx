import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  CommandPalette,
  CommandPaletteFooter,
  CommandPaletteInput,
  useCommandPaletteContext,
} from '@astryxdesign/core/CommandPalette';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { Icon } from '@astryxdesign/core/Icon';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { Terminal } from 'lucide-react';
import type { SearchSource } from '@astryxdesign/core/Typeahead';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import { ladderOf, type Ladder, type Place, type Step } from '../lib/ladder';
import {
  entryId,
  goToList,
  parentScope,
  parseQuery,
  childScope,
  KIND_NAMES,
  KIND_PREFIXES,
  type GoToData,
  type GoToResult,
  type GoToScope,
  type GoToState,
} from '../lib/goTo';
import { currentPlace, recentPlaces, useRecentItems, withCurrent } from '../lib/recent';
import { openPlace } from '../lib/openPlace';
import { shapeDot } from '../lib/stateShapes';
import { sortSessions } from '../state/sessionMru';
import { getSessionSort } from '../state/configDefaults';
import { RecentWindowLabel } from './RecentWindowLabel';
import { KeyHint } from './KeyHint';
import { usePressHint } from '../hooks/usePressHint';
import { NARROW_QUERY, plainTextInput } from '../lib/touch';

interface Props {
  send: (msg: ClientMessage) => void;
}

interface GoToItem {
  id: string;
  label: string;
  auxiliaryData?: { group: string };
  result: GoToResult;
}

/** The kind column's width in characters: `E38`, `:task-264.0`. */
const KIND_MIN = 5;
const KIND_MAX = 14;
const KIND_MAX_NARROW = 9;

// The palette's fixed height keeps the input still while results change.
const PALETTE_HEIGHT = 'min(480px, calc(var(--btm-viewport-height, 100dvh) - 2rem))';

const HELP_KEY = 'ctrl+/';

/** Wrapped hints stay close together. */
const HINT_ROWS = { rowGap: 'var(--spacing-1)' };

/** Above a phone's keyboard, the help scrolls rather than push out the results. Two rows of letters always fit. */
const HELP_SIZE = { maxHeight: 'max(3.25rem, calc(var(--btm-viewport-height, 100dvh) - 16rem))' };

/**
 * Go to (prefix + s): one fuzzy search over epics, tasks, workspaces, sessions, windows, and agent panes.
 * An empty query lists Recent; Tab lists a result's children, Shift+Tab its parent's level. It takes over
 * the keyboard while open (the keybinding hook early-returns on `goToOpen`) and mounts fresh on each opening.
 */
export function GoTo({ send }: Props) {
  const open = useStore((s) => s.goToOpen);
  return open ? <GoToPalette send={send} /> : null;
}

function GoToPalette({ send }: Props) {
  const setOpen = useStore((s) => s.setGoToOpen);
  const epics = useStore((s) => s.epics);
  const tasks = useStore((s) => s.tasks);
  const workspaces = useStore((s) => s.workspaces);
  const allSessions = useStore((s) => s.allSessions);
  const agentPanes = useStore((s) => s.agentPanes);
  const memberNames = useStore((s) => s.memberNames);
  const sessionSort = getSessionSort(useStore((s) => s.config));
  const recentItems = useRecentItems();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const narrow = useMediaQuery(NARROW_QUERY);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressHint = usePressHint(dialogRef);

  const ladder = ladderOf({ epics, tasks, workspaces, allSessions, agentPanes });
  // The nav's Recent, current place included, unabridged.
  const current = useMemo(
    () => withCurrent(recentPlaces(recentItems, ladder, workspaces), currentPlace(ladder, pathname, allSessions)),
    [recentItems, ladder, workspaces, pathname, allSessions],
  );
  const recent = current.places;
  // Sorted once per opening and change: MRU order lives outside the store.
  const sessions = useMemo(() => sortSessions(allSessions, sessionSort), [allSessions, sessionSort]);
  const data = useMemo<GoToData>(
    () => ({ epics, tasks, workspaces, sessions, agentPanes, memberNames }),
    [epics, tasks, workspaces, sessions, agentPanes, memberNames],
  );

  const [query, setQuery] = useState(() => useStore.getState().goToInitialQuery);
  const [scope, setScope] = useState<GoToScope>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  // The help takes room from the list: keep the selected row in view.
  useLayoutEffect(() => {
    dialogRef.current?.querySelector('[role="option"][data-highlighted]')?.scrollIntoView({ block: 'nearest' });
  }, [helpOpen]);
  // What to select once the list for the next query or scope shows: the current place on opening, as Recent has it.
  const [select] = useState<{ current: string | null }>(() => {
    return { current: !query && current.selected ? entryId(current.selected) : null };
  });

  const list = useMemo(() => goToList(ladder, data, recent, scope, query), [ladder, data, recent, scope, query]);
  // Kind labels are mono: one column as wide as the longest, within bounds.
  const kindWidth = Math.min(
    narrow ? KIND_MAX_NARROW : KIND_MAX,
    Math.max(KIND_MIN, ...list.results.map((r) => r.entry.kindLabel?.length ?? 0)),
  );
  const items = useMemo<GoToItem[]>(
    () =>
      list.results.map((result) => ({
        id: result.entry.id,
        label: [result.entry.kindLabel, result.entry.title].filter(Boolean).join(' '),
        ...(list.heading ? { auxiliaryData: { group: list.heading } } : {}),
        result,
      })),
    [list],
  );
  // The query lives here, so the palette only ever bootstraps: each query, scope, or live change is a new source.
  const source = useMemo<SearchSource<GoToItem>>(() => ({ bootstrap: () => items, search: () => items }), [items]);
  const listKey = `${JSON.stringify(scope)}\n${query}`;
  const parsed = parseQuery(query);

  const changeScope = (next: GoToScope, selected: Place | null) => {
    select.current = selected ? entryId(selected) : null;
    setScope(next);
    setQuery('');
  };

  const openStep = (step: Step) => openPlace(ladder, step, send, navigate);

  return (
    <CommandPalette<GoToItem>
      ref={dialogRef}
      isOpen
      label="Go to"
      width={720}
      maxHeight={PALETTE_HEIGHT}
      style={{ height: PALETTE_HEIGHT, insetBlock: '0 calc(100% - var(--btm-viewport-height, 100%))' }}
      searchSource={source}
      input={
        <TrackedInput
          items={items}
          listKey={listKey}
          select={select}
          query={query}
          context={list.context}
          onQuery={(value) => {
            select.current = null;
            setQuery(value);
          }}
          onLeave={() => scope && changeScope(null, null)}
          onHelp={() => setHelpOpen((shown) => !shown)}
          onTab={(item, shift) => {
            const place = item?.result.entry.step.place ?? scopePlace(scope);
            if (!place) return;
            if (!shift) {
              if (item) {
                const next = childScope(ladder, item.result.entry.step.place);
                if (next) changeScope(next, null);
              }
              return;
            }
            // From an empty level, up from the place whose children it lists.
            const up =
              item || !scope || !('children' in scope) ? parentScope(ladder, place) : levelOf(ladder, scope.children);
            if (up) changeScope(up.scope, up.select);
          }}
        />
      }
      emptyBootstrapText={
        parsed.kind && !parsed.text ? (
          <>
            No {KIND_NAMES[parsed.kind]}
            {scope ? ' here' : ''}.
          </>
        ) : query ? (
          <>Nothing matches “{parsed.text}”.</>
        ) : scope ? (
          <>Nothing here.</>
        ) : (
          <>Nothing recent. Type to search, or s and a space for sessions.</>
        )
      }
      footer={
        // Pressing the footer's text keeps focus (and an open keyboard) in the field.
        <CommandPaletteFooter onMouseDown={(event) => event.preventDefault()}>
          {/* Above the hints, so its own stays put. Mounted while empty, to be announced. */}
          <div
            id={helpId}
            role="status"
            className={helpOpen ? 'w-full overflow-y-auto' : 'sr-only'}
            style={HELP_SIZE}
            data-go-to-help
          >
            {helpOpen && <PrefixHelp />}
          </div>
          <HStack gap={4} wrap="wrap" style={HINT_ROWS} data-go-to-hints>
            <KeyHint keys={['enter']} label="open" onPress={pressHint} />
            <KeyHint keys={['tab']} label="children" onPress={pressHint} />
            <KeyHint keys={['shift+tab']} label="parent" onPress={pressHint} />
            {scope && !query && <KeyHint keys={['backspace']} label="every level" onPress={pressHint} />}
            <KeyHint
              keys={[HELP_KEY]}
              label="Filter by type"
              onPress={pressHint}
              expanded={helpOpen}
              controls={helpId}
            />
            <KeyHint keys={['esc']} label="close" onPress={pressHint} />
          </HStack>
        </CommandPaletteFooter>
      }
      onOpenChange={(value) => {
        if (!value) setOpen(false);
      }}
      onValueChange={(id) => {
        const item = items.find((i) => i.id === id);
        if (item) openStep(item.result.entry.step);
      }}
      renderItem={(item) => <ResultRow result={item.result} narrow={narrow} kindWidth={kindWidth} />}
    />
  );
}

/** How to filter by type. The letters come first, to show even where the help has to scroll. */
function PrefixHelp() {
  return (
    <VStack gap={1}>
      <HStack gap={4} wrap="wrap" style={HINT_ROWS}>
        {Object.entries(KIND_PREFIXES).map(([letter, kind]) => (
          <KeyHint
            key={letter}
            keys={[letter]}
            label={kind === 'session' ? 'sessions and windows' : KIND_NAMES[kind]}
          />
        ))}
      </HStack>
      <Text size="sm" color="secondary">
        Start with one letter, then Space:{' '}
        <Text type="inherit" color="primary" className="btm-mono whitespace-nowrap">
          t nav
        </Text>{' '}
        finds tasks matching “nav”.
      </Text>
    </VStack>
  );
}

const scopePlace = (scope: GoToScope) => (scope ? ('children' in scope ? scope.children : scope.top) : null);

/** The level a place is listed in, with it selected. */
function levelOf(ladder: Ladder, place: Place): { scope: GoToScope; select: Place } {
  const up = ladder.parent(place);
  return up && 'step' in up
    ? { scope: { children: up.step.place }, select: place }
    : { scope: { top: place }, select: place };
}

/**
 * The query field. It keeps the selection on the same result through live changes, or on the row in its
 * position if it goes; a new query or level starts at its first row, or the place asked for.
 */
function TrackedInput({
  items,
  listKey,
  select,
  query,
  context,
  onQuery,
  onLeave,
  onHelp,
  onTab,
}: {
  items: GoToItem[];
  listKey: string;
  select: { current: string | null };
  query: string;
  context: string;
  onQuery: (value: string) => void;
  /** Backspace in an empty field: back from a level to every level. */
  onLeave: () => void;
  /** Ctrl+/: show or hide how to filter by type. */
  onHelp: () => void;
  onTab: (item: GoToItem | null, shift: boolean) => void;
}) {
  const palette = useCommandPaletteContext()!;
  const results = palette.searchResults;
  const highlighted = palette.highlightedIndex;
  const setHighlighted = palette.setHighlightedIndex;
  const seen = useRef<unknown>(null);
  const applied = useRef<string | null>(null);
  const tracked = useRef<{ id: string | null; index: number }>({ id: null, index: 0 });

  useLayoutEffect(() => {
    // The palette's results lag a render behind a new source.
    if (results !== items) return;
    const ids = palette.selectableItems.map((item) => item.value);
    if (results === seen.current) {
      // Arrows, Ctrl-N/P, or the pointer moved it.
      if (highlighted >= 0 && ids[highlighted]) tracked.current = { id: ids[highlighted], index: highlighted };
      return;
    }
    seen.current = results;
    let index: number;
    if (applied.current !== listKey) {
      applied.current = listKey;
      const want = select.current;
      select.current = null;
      index = want ? Math.max(0, ids.indexOf(want)) : 0;
    } else {
      const found = tracked.current.id ? ids.indexOf(tracked.current.id) : -1;
      index = found >= 0 ? found : Math.min(tracked.current.index, ids.length - 1);
    }
    // With no rows, nothing stays selected: rows that come back start at the first.
    if (!ids.length) index = -1;
    tracked.current = index >= 0 ? { id: ids[index], index } : { id: null, index: 0 };
    setHighlighted(index);
  }, [results, items, highlighted, setHighlighted, listKey, palette.selectableItems, select]);

  const highlightedItem = () => {
    const value = palette.selectableItems[highlighted]?.value;
    return items.find((item) => item.id === value) ?? null;
  };

  return (
    <CommandPaletteInput
      ref={plainTextInput}
      label="Go to"
      placeholder="Go to an epic, task, workspace, session, or pane"
      value={query}
      onValueChange={onQuery}
      endContent={
        // Bounded, so the field keeps its room; the kind leads, so a cut keeps it.
        <Text
          color="secondary"
          size="sm"
          maxLines={1}
          hasTruncateTooltip={false}
          className="max-w-[min(14rem,30vw)]"
          data-go-to-context
        >
          {context}
        </Text>
      }
      onKeyDown={(event) => {
        if (event.key === 'Backspace' && !query) {
          event.preventDefault();
          onLeave();
          return;
        }
        if (event.key === 'Tab') {
          event.preventDefault();
          onTab(highlightedItem(), event.shiftKey);
          return;
        }
        if (event.ctrlKey && event.key === '/') {
          event.preventDefault();
          if (!event.repeat) onHelp();
          return;
        }
        const count = palette.selectableItems.length;
        if (!count || !event.ctrlKey || (event.key !== 'n' && event.key !== 'p')) return;
        event.preventDefault();
        const step = event.key === 'n' ? 1 : -1;
        setHighlighted((Math.max(highlighted, step > 0 ? -1 : 0) + step + count) % count);
      }}
    />
  );
}

/** Text with the characters at `hits` in bold. */
function Highlighted({ text, hits }: { text: string; hits: number[] }) {
  if (!hits.length) return <>{text}</>;
  const marked = new Set(hits);
  const parts: ReactNode[] = [];
  let run = '';
  let bold = false;
  const flush = (key: number) => {
    if (!run) return;
    parts.push(
      bold ? (
        <Text key={key} type="inherit" weight="bold" color="inherit" data-go-to-hit>
          {run}
        </Text>
      ) : (
        run
      ),
    );
    run = '';
  };
  [...text].forEach((char, i) => {
    if (marked.has(i) !== bold) {
      flush(i);
      bold = !bold;
    }
    run += char;
  });
  flush(text.length);
  return <>{parts}</>;
}

function StateDot({ state, narrow }: { state: GoToState; narrow: boolean }) {
  return (
    <HStack gap={1.5} vAlign="center" className="shrink-0" data-go-to-state={state.shape}>
      {/* The label beside it names the state; narrow, the dot does. */}
      <StatusDot {...shapeDot(state.shape)} label={state.label} aria-hidden={!narrow || undefined} />
      {!narrow && (
        <Text size="sm" color="secondary">
          {state.label}
        </Text>
      )}
    </HStack>
  );
}

/** Shorten the shared part first. Match positions count code points. */
function WindowLabel({
  text,
  hits,
  pane,
  sharedPrefix,
}: {
  text: string;
  hits: number[];
  pane: boolean;
  sharedPrefix?: string;
}) {
  const name = pane ? text.slice(0, text.lastIndexOf('.')) : text;
  const prefix = sharedPrefix ?? name;
  const after = (part: string) => {
    const offset = [...part].length;
    return hits.map((i) => i - offset);
  };
  return (
    <span className="flex min-w-0">
      <span className="flex min-w-0">
        <span className="truncate">
          <Highlighted text={prefix} hits={hits} />
        </span>
        {sharedPrefix && (
          <span className="max-w-[calc(100%-5ch)] shrink-0 truncate" data-go-to-distinct>
            <Highlighted text={name.slice(prefix.length)} hits={after(prefix)} />
          </span>
        )}
      </span>
      {pane && (
        <span className="shrink-0" data-go-to-pane>
          <Highlighted text={text.slice(name.length)} hits={after(name)} />
        </span>
      )}
    </span>
  );
}

function ResultRow({ result, narrow, kindWidth }: { result: GoToResult; narrow: boolean; kindWidth: number }) {
  const { entry, titleHits, labelHits } = result;
  // On one line, a long title gives way first: the path keeps its width, up to 70%.
  const pane = entry.step.place.kind === 'pane';
  const recentWindow = entry.step.place.kind === 'window' && !entry.kindLabel;
  const title =
    recentWindow || pane || result.sharedPrefix ? (
      <>
        <span className="sr-only">{entry.title}</span>
        <span className={recentWindow ? 'min-w-0 flex-1' : 'btm-mono min-w-0'} data-go-to-title aria-hidden>
          {recentWindow ? (
            <RecentWindowLabel session={entry.step.title} title={entry.title} sharedPrefix={result.sharedPrefix} />
          ) : (
            <WindowLabel text={entry.title} hits={titleHits} pane={pane} sharedPrefix={result.sharedPrefix} />
          )}
        </span>
      </>
    ) : (
      <Text
        maxLines={1}
        hasTruncateTooltip={false}
        className={`${entry.mono ? 'btm-mono ' : ''}min-w-0`}
        data-go-to-title
      >
        <Highlighted text={entry.title} hits={titleHits} />
      </Text>
    );
  const path = entry.path && (
    <Text
      size="sm"
      color="secondary"
      maxLines={1}
      hasTruncateTooltip={false}
      className={narrow ? 'min-w-0' : 'max-w-[70%] shrink-0'}
      data-go-to-path
    >
      <Highlighted text={entry.path} hits={result.pathHits} />
    </Text>
  );
  return (
    <HStack gap={3} vAlign="center" className="w-full min-w-0" data-go-to-row={entry.id}>
      {!recentWindow && (
        <span className="btm-mono shrink-0 truncate" style={{ width: `${kindWidth}ch` }} data-go-to-kind>
          {entry.kindLabel ? (
            <Text size="sm" color="secondary">
              {pane ? (
                <WindowLabel text={entry.kindLabel} hits={labelHits} pane />
              ) : (
                <Highlighted text={entry.kindLabel} hits={labelHits} />
              )}
            </Text>
          ) : (
            <Icon icon={Terminal} size="sm" color="secondary" label="Session" />
          )}
        </span>
      )}
      {narrow ? (
        <VStack as="span" gap={0} className="min-w-0 flex-1">
          {title}
          {path}
        </VStack>
      ) : (
        <HStack as="span" gap={2} vAlign="center" className="min-w-0 flex-1">
          {title}
          {path}
        </HStack>
      )}
      {entry.state && <StateDot state={entry.state} narrow={narrow} />}
    </HStack>
  );
}
