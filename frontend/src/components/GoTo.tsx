import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Terminal } from 'lucide-react';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import { ladderOf, type Ladder, type Place } from '../lib/ladder';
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
import { sortSessions } from '../state/sessionMru';
import { getSessionSort } from '../state/configDefaults';
import { RecentWindowName } from './RecentWindowName';
import { KeyHint } from '../ui/KeyHint';
import { Palette } from '../ui/Palette';
import { StateDot } from '../ui/StateDot';
import { Text } from '../ui/Text';
import { useMediaQuery } from '../ui/useMediaQuery';
import { keep, useKept } from '../hooks/useKept';
import { useLevel, useLevelEntry } from '../hooks/useLevel';
import { usePressHint } from '../hooks/usePressHint';
import { NARROW_QUERY } from '../lib/touch';

interface Props {
  send: (msg: ClientMessage) => void;
}

interface GoToItem {
  id: string;
  result: GoToResult;
}

/** The kind column's width in characters: `E38`, `:task-264.0`. */
const KIND_MIN = 5;
const KIND_MAX = 14;
const KIND_MAX_NARROW = 9;
/** What a shared prefix keeps of its width before its window's own ending is cut off. */
const PREFIX_MIN = 5;

const HELP_KEY = 'ctrl+/';

/** Wrapped hints stay close together. */
const HINTS = 'flex flex-wrap items-center gap-x-4 gap-y-1 pointer-coarse:gap-y-0';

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

  const keepLevel = useLevel('find', () => setOpen(false));
  // Back from a result finds the words again. Elsewhere it opens anew.
  const entry = useLevelEntry('find');
  const [query, setQuery, forgetQuery] = useKept('find', '', entry);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  const helpRef = useRef<HTMLDivElement>(null);
  // In a short window the footer scrolls too.
  useLayoutEffect(() => {
    if (helpOpen) helpRef.current?.scrollIntoView({ block: 'nearest' });
  }, [helpOpen]);
  // A level, and the place to start at in it: the current one on opening, as Recent has it.
  const [first] = useState(() => (current.selected ? entryId(current.selected) : null));
  const [{ scope, start }, setLevel, forgetLevel] = useKept<{ scope: GoToScope; start: string | null }>(
    'find-level',
    { scope: null, start: first },
    entry,
  );
  // Its entry goes a moment later. Until then it could be opened again.
  const close = () => {
    forgetQuery();
    forgetLevel();
    setOpen(false);
  };

  const list = useMemo(() => goToList(ladder, data, recent, scope, query), [ladder, data, recent, scope, query]);
  // Kind labels are mono: one column as wide as the longest, within bounds.
  const kindWidth = Math.min(
    narrow ? KIND_MAX_NARROW : KIND_MAX,
    Math.max(KIND_MIN, ...list.results.map((r) => r.entry.kindLabel?.length ?? 0)),
  );
  const items = useMemo<GoToItem[]>(() => list.results.map((result) => ({ id: result.entry.id, result })), [list]);
  const row = useCallback(
    ({ result }: GoToItem) => ({ title: <ResultRow result={result} narrow={narrow} kindWidth={kindWidth} /> }),
    [narrow, kindWidth],
  );
  const parsed = parseQuery(query);

  const changeScope = (next: GoToScope, selected: Place | null) => {
    setLevel({ scope: next, start: selected ? entryId(selected) : null });
    setQuery('');
  };

  /** Tab: the children of `item`. Shift+Tab: the level above, with the parent selected. */
  const changeLevel = (item: GoToItem | null, up: boolean) => {
    const place = item?.result.entry.step.place ?? scopePlace(scope);
    if (!place) return;
    if (!up) {
      const next = item && childScope(ladder, place);
      if (next) changeScope(next, null);
      return;
    }
    // From an empty level, up from the place whose children it lists.
    const parent =
      item || !scope || !('children' in scope) ? parentScope(ladder, place) : levelOf(ladder, scope.children);
    if (parent) changeScope(parent.scope, parent.select);
  };

  return (
    <Palette<GoToItem>
      ref={dialogRef}
      label="Go to"
      listLabel="Commands"
      placeholder="Go to an epic, task, workspace, session, or pane"
      wide
      query={query}
      onQuery={(value) => {
        setLevel({ scope, start: null });
        setQuery(value);
      }}
      items={items}
      list={`${JSON.stringify(scope)}\n${query}`}
      start={start}
      row={row}
      heading={list.heading ?? undefined}
      onKeyDown={(event, item) => {
        if (event.key === 'Backspace' && !query) {
          event.preventDefault();
          if (scope) changeScope(null, null);
        } else if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          changeLevel(item, event.shiftKey);
        } else if (event.ctrlKey && event.key === '/') {
          event.preventDefault();
          if (!event.repeat) setHelpOpen((shown) => !shown);
        }
      }}
      onPick={(item) => {
        // It may still wait for its entry.
        keepLevel((entry) => {
          keep(entry, 'find', query);
          keep(entry, 'find-level', { scope, start });
        });
        openPlace(ladder, item.result.entry.step, send, navigate);
        setOpen(false);
      }}
      onClose={close}
      end={
        // Bounded, so the field keeps its room; the kind leads, so a cut keeps it.
        <span className="flex max-w-[30vw]">
          <Text variant="supporting" className="max-w-56 truncate" data-go-to-context>
            {list.context}
          </Text>
        </span>
      }
      empty={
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
        <>
          {/* Above the hints, so its own stays put. Mounted while empty, to be announced. */}
          <div
            ref={helpRef}
            id={helpId}
            role="status"
            className={helpOpen ? 'relative overflow-y-auto pointer-coarse:pt-2' : 'sr-only'}
            style={HELP_SIZE}
            data-go-to-help
          >
            {helpOpen && <PrefixHelp />}
          </div>
          <div className={HINTS} data-go-to-hints>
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
          </div>
        </>
      }
    />
  );
}

/** How to filter by type. The letters come first, to show even where the help has to scroll. */
function PrefixHelp() {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {Object.entries(KIND_PREFIXES).map(([letter, kind]) => (
          <KeyHint
            key={letter}
            keys={[letter]}
            label={kind === 'session' ? 'sessions and windows' : KIND_NAMES[kind]}
          />
        ))}
      </div>
      <Text variant="supporting">
        Start with one letter, then Space:{' '}
        <Text variant="inherit" color="primary" mono className="whitespace-nowrap">
          t nav
        </Text>{' '}
        finds tasks matching “nav”.
      </Text>
    </div>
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
        <Text key={key} variant="inherit" weight="bold" data-go-to-hit>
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

function State({ state, narrow }: { state: GoToState; narrow: boolean }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5" data-go-to-state={state.shape}>
      {/* The label beside it names the state; narrow, the dot does. */}
      <StateDot shape={state.shape} label={narrow ? state.label : undefined} />
      {!narrow && <Text variant="supporting">{state.label}</Text>}
    </span>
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
          <span className="shrink-0 truncate" style={{ maxWidth: `calc(100% - ${PREFIX_MIN}ch)` }} data-go-to-distinct>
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
            <RecentWindowName session={entry.step.title} title={entry.title} sharedPrefix={result.sharedPrefix} />
          ) : (
            <WindowLabel text={entry.title} hits={titleHits} pane={pane} sharedPrefix={result.sharedPrefix} />
          )}
        </span>
      </>
    ) : (
      <Text mono={entry.mono} className="min-w-0 truncate" data-go-to-title>
        <Highlighted text={entry.title} hits={titleHits} />
      </Text>
    );
  const path = entry.path && (
    <Text
      variant="supporting"
      className={narrow ? 'min-w-0 truncate' : 'max-w-[70%] shrink-0 truncate'}
      data-go-to-path
    >
      <Highlighted text={entry.path} hits={result.pathHits} />
    </Text>
  );
  return (
    <span className="flex min-w-0 items-center gap-3" data-go-to-row={entry.id}>
      {!recentWindow && (
        <span className="btm-mono shrink-0 truncate" style={{ width: `${kindWidth}ch` }} data-go-to-kind>
          {entry.kindLabel ? (
            <Text variant="supporting" mono>
              {pane ? (
                <WindowLabel text={entry.kindLabel} hits={labelHits} pane />
              ) : (
                <Highlighted text={entry.kindLabel} hits={labelHits} />
              )}
            </Text>
          ) : (
            <Text variant="supporting">
              <Terminal role="img" aria-label="Session" className="size-4" />
            </Text>
          )}
        </span>
      )}
      {/* A flex item, so that its texts are cut off. */}
      <span className={narrow ? 'flex min-w-0 flex-1 flex-col' : 'flex min-w-0 flex-1 items-center gap-2'}>
        {title}
        {path}
      </span>
      {entry.state && <State state={entry.state} narrow={narrow} />}
    </span>
  );
}
