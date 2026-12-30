import { ChevronLeft } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useArmedKeys } from '../../hooks/useArmedKeys';
import { usePlaceEntry } from '../../hooks/useLevel';
import { useLadderState } from '../../hooks/useLadderState';
import { placeOfPath } from '../../lib/goTo';
import { needsYouItems } from '../../lib/needsYou';
import { MORE_PATH, PHONE_TABS, placeAbove, placeName, placesAbove, rootName, workKind } from '../../lib/phonePlaces';
import { entryNow, leavePlace, levelNow, noteStep, placeNow, steps, type Entry } from '../../lib/steps';
import { PHONE_QUERY } from '../../lib/touch';
import { pressKey, takesKeys } from '../../lib/touchKeys';
import { tabTrail } from '../../lib/trail';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { IconButton } from '../../ui/Button';
import { DialogOver } from '../../ui/Dialog';
import { useKeyboardOpen } from '../../ui/keyboard';
import { BackButton, GoToButton as GoToTrigger, KeyRow, ScreenBar, ScreenTabs, type ScreenTab } from '../../ui/Screen';
import { useMediaQuery } from '../../ui/useMediaQuery';
import { PhoneGoTo } from './PhoneGoTo';

/** Notes where this tab goes, and puts the levels above a page it opened with under it. */
export function usePhoneTrail(phone: boolean) {
  const { key, pathname, search } = useLocation();
  const type = useNavigationType();
  const path = pathname + search;
  useLayoutEffect(() => {
    noteStep(path, type === 'PUSH');
  }, [key, path, type]);
  const state = useLadderState();
  // A task names its epic once both have come.
  const loaded = useStore((s) => s.tasksLoaded && s.epicsLoaded);
  const seeded = useRef(false);
  useEffect(() => {
    if (!phone || !loaded || seeded.current) return;
    seeded.current = true;
    tabTrail().seed(placesAbove(path, state), path);
  }, [phone, loaded, path, state]);
}

/** One browser entry for all the roots. Its path names Back from a place opened there. */
export function useSwitchRoot() {
  const navigate = useNavigate();
  const { key, type } = usePlaceEntry();
  const { state } = useLocation();
  const switchRoot = (path: string, { focusKind = false, tab = false } = {}) => {
    // Go to shares the tabs' one entry. Read its keys only once we get there.
    const replace = () => {
      const { pathname, search } = window.location;
      const previous = entryNow()?.usr;
      const workPath = workKind(pathname) ? pathname : previous?.workPath;
      const to = tab && path === PHONE_TABS.Work && workPath ? workPath : path;
      if (pathname === to && !search) return;
      const tabKeys = { ...previous?.tabKeys };
      if (rootName(pathname)) tabKeys[pathname] ??= placeNow();
      navigate(to, { replace: true, state: { tabKeys, workPath, focusKind } });
    };
    steps.after(() => {
      // A dialog may just have closed, with its entry still on top.
      if (levelNow()?.place === key) navigate(-1);
      steps.after(() => {
        if (placeNow() !== key) return;
        if (tab && !rootName(window.location.pathname)) {
          const depth = tabTrail().stepsBackTo((path) => !!rootName(path.split('?')[0]));
          if (depth) navigate(-depth);
        }
        steps.after(replace);
      });
    });
  };
  return { switchRoot, focusKind: type === 'REPLACE' && (state as Entry['usr'])?.focusKind };
}

export function PhoneTabs({ current, needs }: { current?: ScreenTab; needs?: number }) {
  const { switchRoot } = useSwitchRoot();
  const count = useStore((s) => needs ?? needsYouItems(s.tasks, s.allSessions).count);
  if (useKeyboardOpen() && current) return null;
  const choose = (tab: ScreenTab) => switchRoot(PHONE_TABS[tab], { tab: true });
  return <ScreenTabs current={current} needs={count} onChoose={choose} />;
}

/** Goes where a swipe and Android's Back go. A tab that knows of no place before goes up a level. */
export function PhoneBack({ compact }: { compact?: boolean }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const state = useLadderState();
  const path = pathname + search;
  const up = placeAbove(path, state) ?? '/';
  const previous = tabTrail().previous();
  const to = placeName(previous?.path ?? up, path, state, previous?.pane);
  const back = () => leavePlace(navigate, up);
  return compact ? (
    <IconButton
      className="min-h-11 min-w-11"
      label={`Back to ${to}`}
      tooltip={false}
      icon={<ChevronLeft />}
      onClick={back}
    />
  ) : (
    <BackButton compact to={to} onClick={back} />
  );
}

const GoTo = createContext(() => {});
export const useOpenGoTo = () => useContext(GoTo);

export function GoToButton({ quiet = false }: { quiet?: boolean }) {
  return <GoToTrigger quiet={quiet} onClick={useOpenGoTo()} />;
}

/** Both the window name and the bar open the same sheet, including in a chat. */
export function PhoneDialogs({ children, send }: { children: ReactNode; send: (message: ClientMessage) => void }) {
  const { pathname, search, key } = useLocation();
  const path = pathname + search;
  const state = useLadderState();
  const phone = useMediaQuery(PHONE_QUERY);
  const type = useNavigationType();
  const [open, setOpen] = useState<{ key: string; windowId?: string } | null>(null);
  const show = useCallback(() => {
    const place = placeOfPath(pathname, useStore.getState().allSessions);
    setOpen({ key, windowId: place?.kind === 'window' ? place.id : undefined });
  }, [key, pathname]);
  if (open && open.key !== key) {
    // Renaming a session or window replaces the address of the same window.
    const place = placeOfPath(pathname, state.allSessions);
    const renamed = type === 'REPLACE' && place?.kind === 'window' && place.id === open.windowId;
    setOpen(renamed ? { ...open, key } : null);
  }
  return (
    <DialogOver value={placeName(path, path, state)}>
      <GoTo value={show}>{children}</GoTo>
      {phone && open && (
        <PhoneGoTo windowId={open.windowId} send={send} onClose={() => setOpen(null)} tabs={<PhoneTabs />} />
      )}
    </DialogOver>
  );
}

const subscribeFocus = (changed: () => void) => {
  document.addEventListener('focusin', changed);
  document.addEventListener('focusout', changed);
  return () => {
    document.removeEventListener('focusin', changed);
    document.removeEventListener('focusout', changed);
  };
};
/** Whether the element with the focus is one that `matches`. */
const useFocused = (matches: (focused: Element | null) => boolean) =>
  useSyncExternalStore(subscribeFocus, () => matches(document.activeElement));

/** Into the window's terminal, or an editor over it. A popup has its own keys. */
const typesInTerminal = (focused: Element | null) => takesKeys(focused) && !focused!.closest('[data-popup]');

/** Esc, Tab, Ctrl, and arrows for the focused terminal. Ctrl also takes the keyboard's next letter. */
export function PhoneKeys() {
  const [ctrl, setCtrl] = useState(false);
  const press = (key: string) => {
    pressKey(null, key, { ctrlKey: ctrl });
    setCtrl(false);
  };
  useArmedKeys({ armed: ctrl, press, disarm: () => setCtrl(false) });
  return <KeyRow ctrl={ctrl} onCtrlChange={setCtrl} onKey={press} />;
}

/** A place's bar: Back, Go to and its action, or a terminal's keys. None beside a text field's keyboard, which needs the room. */
export function usePhoneBar(action?: ReactNode): ReactNode {
  const { pathname } = useLocation();
  const keyboard = useKeyboardOpen();
  const terminal = useFocused(typesInTerminal);
  if (keyboard) return terminal ? <PhoneKeys /> : null;
  return (
    <ScreenBar>
      <PhoneBack />
      <div className="flex shrink-0 items-center gap-1">
        {pathname !== MORE_PATH && <GoToButton quiet={!!action} />}
        {action}
      </div>
    </ScreenBar>
  );
}
