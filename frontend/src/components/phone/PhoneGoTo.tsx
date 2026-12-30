import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useLadderState } from '../../hooks/useLadderState';
import { entryId, placeOfPath } from '../../lib/goTo';
import { ladderOf, type Place } from '../../lib/ladder';
import { openPlace } from '../../lib/openPlace';
import { phoneGoTo } from '../../lib/phoneGoTo';
import { epicPlace, subpagePath, taskPlace, workspacePlace } from '../../lib/phonePlaces';
import { useRecentItems } from '../../lib/recent';
import { workspacePath } from '../../lib/views';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { Dialog, DialogBody } from '../../ui/Dialog';
import { ListRow } from '../../ui/ListRow';
import { PhoneSection } from './PhonePage';
import { NumberedRow, WindowRow } from './PlaceRows';
import { useStill } from './useOverview';
import { useShown } from './usePageActions';

interface Props {
  send: (message: ClientMessage) => void;
  onClose: () => void;
  tabs: ReactNode;
}

export function PhoneGoTo({ send, onClose, tabs }: Props) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const shown = useShown();
  const { state, items } = useStill({ state: useLadderState(), items: useRecentItems() });
  const { above, docs, title, beside, recent } = phoneGoTo(pathname, search, state, items);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    // A focused row may have disappeared.
    if (document.activeElement === document.body) dialog.current?.focus({ preventScroll: true });
  });

  const open = (place: Place) => {
    const live = useStore.getState();
    if (!shown() || (place.kind === 'window' && !live.workspacesLoaded)) return;
    const ladder = ladderOf(live);
    const step = ladder.step(place);
    if (!step || step.place.kind !== place.kind) return;
    onClose();
    if (place.kind === 'workspace') return navigate(workspacePath(place.id));
    const here = placeOfPath(pathname, live.allSessions);
    const replace =
      here?.kind === 'window' &&
      place.kind === 'window' &&
      live.allSessions.some(
        ({ windows }) => windows.some((win) => win.id === here.id) && windows.some((win) => win.id === place.id),
      );
    openPlace(ladder, step, send, (path) => navigate(path, { replace }));
  };
  const row = (place: Place) => {
    const key = entryId(place);
    const onClick = () => open(place);
    if (place.kind === 'window') {
      for (const session of state.allSessions) {
        const window = session.windows.find((win) => win.id === place.id);
        if (window) return <WindowRow key={key} session={session} window={window} state={state} onClick={onClick} />;
      }
      return null;
    }
    const task = place.kind === 'task' && state.tasks.find((item) => item.id === place.id);
    const text = task
      ? taskPlace(task, state)
      : place.kind === 'epic'
        ? epicPlace(place.id, state)
        : place.kind === 'workspace'
          ? workspacePlace(place.id, state)
          : null;
    if (!text?.id || !text.state) return null;
    return <NumberedRow key={key} title={text.title || text.id} id={text.id} state={text.state} onClick={onClick} />;
  };
  return (
    <Dialog ref={dialog} title="Go to" open sheet flush onClose={onClose}>
      <DialogBody className="flex flex-col gap-3 px-3 py-3">
        {(above.length > 0 || docs) && (
          <PhoneSection title="Above this">
            {above.map(row)}
            {docs && <ListRow title="Docs" onClick={() => navigate(subpagePath(pathname, 'docs'))} />}
          </PhoneSection>
        )}
        {beside.length > 0 && <PhoneSection title={title}>{beside.map(row)}</PhoneSection>}
        {recent.length > 0 && <PhoneSection title="Recent">{recent.map(row)}</PhoneSection>}
      </DialogBody>
      {tabs}
    </Dialog>
  );
}
