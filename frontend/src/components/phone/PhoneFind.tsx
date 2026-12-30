import { Search } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useKept } from '../../hooks/useKept';
import { useLadderState } from '../../hooks/useLadderState';
import { ladderOf, type Step } from '../../lib/ladder';
import { openPlace } from '../../lib/openPlace';
import { findPlaces } from '../../lib/phoneFind';
import { findWords } from '../../lib/phonePlaces';
import { recentPlaces, useRecentItems } from '../../lib/recent';
import { hideKeyboard } from '../../lib/touchKeys';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { TextInput } from '../../ui/Field';
import { ScreenBar } from '../../ui/Screen';
import { useNow } from '../tasks/TasksView';
import { PhoneTabs } from './PhoneBar';
import { NewSheet } from './PhoneNew';
import { PhonePage, PhoneSection } from './PhonePage';
import { EpicRow, SessionRow, WindowRow, WorkspaceRow } from './PlaceRows';
import { TaskRow } from './TaskRow';

const RECENT = 10;
const SHOWN = 20;

/** Any task, epic, or session. Its field is in the thumb's reach, over the keyboard. */
export function PhoneFind({ send }: { send: (message: ClientMessage) => void }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const [{ words, linked }, setQuery] = useKept('query', { words: findWords(search), linked: true });
  const [limit, setLimit] = useKept('limit', SHOWN);
  const state = useLadderState();
  const memberNames = useStore((s) => s.memberNames);
  const recentItems = useRecentItems();
  const now = useNow(60_000);
  const results = useRef<HTMLDivElement>(null);
  const ladder = ladderOf(state);
  const asked = !!words.trim();
  const found = useMemo(
    () => findPlaces(ladder, { ...state, sessions: state.allSessions, memberNames }, words, linked),
    [ladder, state, memberNames, words, linked],
  );
  const recent = recentPlaces(recentItems, ladder, state.workspaces).flatMap((place) => ladder.step(place) ?? []);
  const steps = asked ? found.slice(0, limit) : recent.slice(0, RECENT);
  const row = (step: Step) => {
    const { place } = step;
    const key = `${place.kind}:${place.id}`;
    const open = () => openPlace(ladder, step, send, navigate);
    switch (place.kind) {
      case 'task': {
        const task = state.tasks.find((item) => item.id === place.id);
        return task && <TaskRow key={key} task={task} now={now} inEpic />;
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
                  setLimit(SHOWN);
                  results.current?.closest('[data-keep-scroll]')?.scrollTo({ top: 0 });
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
          <PhoneSection title={asked ? 'Found' : 'Recent'}>{steps.map(row)}</PhoneSection>
        ) : asked ? (
          <EmptyState compact title={`Nothing found for “${words.trim()}”`} />
        ) : (
          <EmptyState compact title="Nothing recent" description="Find any task, epic, or session." />
        )}
        {asked && found.length > limit && (
          <Button variant="ghost" className="min-h-11 w-full" onClick={() => setLimit(limit + SHOWN)}>
            Show more
          </Button>
        )}
      </div>
    </PhonePage>
  );
}
