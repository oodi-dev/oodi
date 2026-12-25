import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useArmedKeys } from '../../hooks/useArmedKeys';
import { useLadderState } from '../../hooks/useLadderState';
import { placeAbove, placeName, placesAbove } from '../../lib/phonePlaces';
import { leavePlace, noteStep } from '../../lib/steps';
import { pressKey, takesKeys } from '../../lib/touchKeys';
import { tabTrail } from '../../lib/trail';
import { useStore } from '../../state/store';
import { DialogOver } from '../../ui/Dialog';
import { useKeyboardOpen } from '../../ui/keyboard';
import { ChevronLeft } from 'lucide-react';
import { IconButton } from '../../ui/Button';
import { BackButton, KeyRow, ScreenBar } from '../../ui/Screen';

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
    <BackButton to={to} onClick={back} />
  );
}

/** Names the place for the dialogs over it, whose Back goes to it. */
export function PhoneDialogs({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  const path = pathname + search;
  const state = useLadderState();
  return <DialogOver value={placeName(path, path, state)}>{children}</DialogOver>;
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

/** A place's bar: Back and its action, or a terminal's keys. None beside a text field's keyboard, which needs the room. */
export function usePhoneBar(action?: ReactNode): ReactNode {
  const keyboard = useKeyboardOpen();
  const terminal = useFocused(typesInTerminal);
  if (keyboard) return terminal ? <PhoneKeys /> : null;
  return (
    <ScreenBar>
      <PhoneBack />
      {action}
    </ScreenBar>
  );
}
