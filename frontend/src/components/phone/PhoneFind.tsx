import { Search } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useKept } from '../../hooks/useKept';
import { useLadderState } from '../../hooks/useLadderState';
import { ladderOf, type Step } from '../../lib/ladder';
import { openPlace } from '../../lib/openPlace';
import { FIND_KINDS, findPlaces, type FindKind } from '../../lib/phoneFind';
import { findWords, taskAsks } from '../../lib/phonePlaces';
import { recentPlaces, useRecentItems } from '../../lib/recent';
import { hideKeyboard } from '../../lib/touchKeys';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { TextInput } from '../../ui/Field';
import { ScreenBar } from '../../ui/Screen';
import { Text } from '../../ui/Text';
import { useNow } from '../tasks/TasksView';
import { PhoneTabs } from './PhoneBar';
import { NewSheet } from './PhoneNew';
import { PhonePage, PhoneSection } from './PhonePage';
import { EpicRow, SessionRow, WindowRow, WorkspaceRow } from './PlaceRows';
import { TaskRow } from './TaskRow';
import { useStill } from './useOverview';

const RECENT = 10;
const SHOWN = 20;

/** Any task, epic, or session. Its field is in the thumb's reach, over the keyboard. */
export function PhoneFind({ send }: { send: (message: ClientMessage) => void }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const [{ words, linked }, setQuery] = useKept('query', { words: findWords(search), linked: true });
  const [kind, setKind] = useKept<FindKind>('kind', 'all');
  const [limit, setLimit] = useKept('limit', SHOWN);
  const { state, memberNames, recentItems, now } = useStill({
    state: useLadderState(),
    memberNames: useStore((s) => s.memberNames),
    recentItems: useRecentItems(),
    now: useNow(60_000),
  });
  const results = useRef<HTMLDivElement>(null);
  const ladder = ladderOf(state);
  const asked = !!words.trim();
  const browsing = kind !== 'all';
  const reset = () => {
    setLimit(SHOWN);
    results.current?.closest('[data-keep-scroll]')?.scrollTo({ top: 0 });
  };
  const found = useMemo(
    () => findPlaces(ladder, { ...state, sessions: state.allSessions, memberNames }, words, { linked, kind }),
    [ladder, state, memberNames, words, linked, kind],
  );
  const steps =
    asked || browsing
      ? found.slice(0, limit)
      : recentPlaces(recentItems, ladder, state.workspaces)
          .flatMap((place) => ladder.step(place) ?? [])
          .slice(0, RECENT);
  const row = (step: Step) => {
    const { place } = step;
    const key = `${place.kind}:${place.id}`;
    const open = () => {
      const current = ladderOf(useStore.getState());
      const live = current.step(place);
      if (live) openPlace(current, live, send, navigate);
    };
    switch (place.kind) {
      case 'task': {
        const task = state.tasks.find((item) => item.id === place.id);
        return task && <TaskRow key={key} task={task} now={now} asks={taskAsks(task, state.allSessions)} inEpic />;
      }
      case 'epic': {
        const epic = state.epics.find((item) => item.id === place.id);
        return epic && <EpicRow key={key} epic={epic} state={state} />;
      }
      case 'workspace': {
        const workspace = state.workspaces.find((item) => item.id === place.id);
        return workspace && <WorkspaceRow key={key} workspace={workspace} state={state} />;
      }
      case 'window':
        return state.allSessions.map((session) => {
          const window = session.windows.find((item) => item.id === place.id);
          return window && <WindowRow key={key} session={session} window={window} state={state} onClick={open} />;
        });
      default:
        return <SessionRow key={key} session={state.allSessions.find(({ id }) => id === place.id)!} onClick={open} />;
    }
  };
  return (
    <PhonePage
      place={{ title: 'Find', actions: <NewSheet /> }}
      bar={
        <>
          <div role="group" aria-label="Kind" className="flex justify-between px-1 pt-2">
            {(Object.keys(FIND_KINDS) as FindKind[]).map((value) => (
              <Button
                key={value}
                variant="ghost"
                className="min-h-11 min-w-11 grow px-0.5"
                aria-pressed={value === kind}
                onClick={() => {
                  if (kind === value) return;
                  setKind(value);
                  reset();
                }}
              >
                <Text variant="supporting" color="primary" weight="medium">
                  {FIND_KINDS[value]}
                </Text>
              </Button>
            ))}
          </div>
          <ScreenBar>
            <form
              role="search"
              className="min-w-0 flex-1"
              onSubmit={(event) => {
                event.preventDefault();
                hideKeyboard();
              }}
            >
              <TextInput
                label="Find by number, title, or name"
                hideLabel
                placeholder="Number, title, or name"
                icon={<Search aria-hidden className="size-4" />}
                size="lg"
                clearable
                enterKeyHint="search"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                value={words}
                onChange={(value) => {
                  setQuery({ words: value, linked: false });
                  reset();
                }}
              />
            </form>
          </ScreenBar>
          <PhoneTabs current="Find" />
        </>
      }
    >
      <div ref={results} className="flex flex-col gap-1" data-phone-find>
        {steps.length > 0 ? (
          <PhoneSection title={asked ? 'Found' : browsing ? 'All' : 'Recent'}>{steps.map(row)}</PhoneSection>
        ) : asked ? (
          <EmptyState compact title={`Nothing found for “${words.trim()}”`} />
        ) : browsing ? (
          <EmptyState compact title={`No ${FIND_KINDS[kind].toLowerCase()} found`} />
        ) : (
          <EmptyState compact title="Nothing recent" description="Choose a kind or search by number, title, or name." />
        )}
        {found.length > limit && (
          <Button variant="ghost" className="min-h-11 w-full" onClick={() => setLimit(limit + SHOWN)}>
            Show more
          </Button>
        )}
      </div>
    </PhonePage>
  );
}
