import { memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import type { SessionSnapshot } from '../generated/protocol';
import { ladderOf } from '../lib/ladder';
import { fitSession, sessionMenuOpen, windowLinks } from '../lib/location';
import { getPrefix, getSessionSort } from '../state/configDefaults';
import { sortSessions } from '../state/sessionMru';
import { runAction } from '../hooks/useKeybindings';
import { useWindowList } from '../hooks/useWindowList';
import { SYSTEM_SESSION_TIP } from '../state/sessionNavigation';
import { PAGE_TITLES, sessionPath, type PageRoute } from '../lib/views';
import {
  DotButton,
  DotDisplay,
  DotKey,
  DotLink,
  DotPortal,
  DotRow,
  DotSlot,
  DotText,
  DotTitle,
  DotWindows,
  useDotDisplay,
  windowLabel,
} from '../ui/DotDisplay';
import type { DotLabel } from '../ui/dotText';
import { Menu, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator } from '../ui/Menu';
import { Text } from '../ui/Text';
import { Tooltip } from '../ui/Tooltip';

type Send = (message: ClientMessage) => void;

/** Desktop only. Narrow screens and phones keep their footers. */
export function LocationBar({
  route,
  sessionId,
  send,
}: {
  route: PageRoute | null;
  sessionId: string | null;
  send: Send;
}) {
  const session = useStore((s) => (route ? undefined : s.allSessions.find((item) => item.id === sessionId)));
  return (
    <DotDisplay data-location-bar={route ? 'page' : 'window'}>
      {route ? <PageBar route={route} /> : session && <SessionBar session={session} send={send} />}
    </DotDisplay>
  );
}

/** Alone in following the prefix, so that arming it lays out nothing. */
function PrefixMark(props: { text?: string; left?: number }) {
  const prefix = useStore((s) => getPrefix(s.config));
  const active = useStore((s) => s.prefixActive);
  return <DotKey {...props} keys={prefix} active={active} />;
}

function PageBar({ route }: { route: PageRoute }) {
  const setActionsSlot = useStore((s) => s.setLocationActionsSlot);
  return (
    <>
      <nav aria-label="Location">
        <DotRow side="start">
          <DotTitle data-page-title>{PAGE_TITLES[route.page]}</DotTitle>
        </DotRow>
      </nav>
      <DotRow side="end">
        <PrefixMark />
        <DotSlot onSlot={setActionsSlot} data-location-actions />
      </DotRow>
    </>
  );
}

const SessionBar = memo(function SessionBar({ session, send }: { session: SessionSnapshot; send: Send }) {
  const { cols } = useDotDisplay();
  const ladder = useStore(ladderOf);
  const prefix = useStore((s) => getPrefix(s.config));
  const { windows, current, choose } = useWindowList(session, send);
  const links = session.windows.map(({ id }) => windowLinks(ladder, id));
  const fit = fitSession(cols, {
    session: sessionLabel(session),
    system: !!session.owner,
    prefix,
    windows: windows.map(windowLabel),
    links: links.map((links) => links.map(({ label }) => label)),
    active: session.active_window,
  });
  return (
    <nav aria-label="Location">
      <DotRow side="start">
        <SessionMenu session={session} send={send} text={fit.session.text} />
        {fit.system && (
          <Tooltip content={SYSTEM_SESSION_TIP}>
            <DotText color="teal">system</DotText>
          </Tooltip>
        )}
      </DotRow>
      <DotWindows
        label="Windows"
        list={session.id}
        windows={windows}
        value={current}
        onChange={choose}
        left={fit.left}
        right={fit.right}
      />
      <PrefixMark text={fit.prefixText} left={fit.prefix} />
      <DotRow side="end">
        {links[session.active_window]
          ?.filter(({ label }) => fit.links.includes(label))
          .map(({ label, title, route }) => (
            <DotLink key={label} to={route} title={title}>
              {label}
            </DotLink>
          ))}
      </DotRow>
    </nav>
  );
});

const sandboxed = (session: SessionSnapshot) => session.runtime.type === 'multipass';

const sessionLabel = (session: SessionSnapshot, open = false): DotLabel => ({
  text: session.name,
  marks: [...(sandboxed(session) ? (['box'] as const) : []), open ? 'up' : 'down'],
});

/** `text` is the session's name, perhaps cut. */
function SessionMenu({ session, send, text }: { session: SessionSnapshot; send: Send; text: string }) {
  const navigate = useNavigate();
  const sessions = useStore((s) => s.allSessions);
  const sort = useStore((s) => getSessionSort(s.config));
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const show = (open: boolean) => {
    setOpen(open);
    if (!open) setQuery('');
  };
  const filter = useRef<HTMLInputElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const search = query.trim().toLowerCase();
  const matches = sortSessions(sessions, sort).filter((s) => s.name.toLowerCase().includes(search));
  const targetId = search ? matches[0]?.id : session.id;
  const observeRows = useCallback((rows: HTMLDivElement | null) => {
    if (!rows) return;
    const observer = new ResizeObserver(() => {
      const row = rows.querySelector(':focus') ?? (document.activeElement === filter.current ? target.current : null);
      row?.scrollIntoView({ block: 'nearest' });
    });
    observer.observe(rows);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    // A live update can remove the focused row.
    if (document.activeElement === document.body && sessionMenuOpen()) filter.current?.focus();
  }, [sessions]);
  useLayoutEffect(() => {
    target.current?.scrollIntoView({ block: 'nearest' });
  }, [search, targetId]);
  const choose = (id: string) => {
    const picked = sessions.find((s) => s.id === id);
    if (!picked) return;
    const active = picked.windows[picked.active_window]?.id;
    useStore.getState().setRecentWindowsOpen(false, active);
    if (picked.id === session.id) return;
    // Closed first, as panes leave the focus in an open menu.
    flushSync(() => show(false));
    navigate(sessionPath(picked));
  };
  const action = (name: string) =>
    runAction(name, session.id, send, (name) => navigate(`/s/${encodeURIComponent(name)}`));
  const label = sandboxed(session) ? `${session.name}, sandboxed` : session.name;
  return (
    <Menu
      label={label}
      className="max-h-[min(--spacing(105),var(--available-height))] w-75"
      open={open}
      onOpenChange={show}
      filter={{ label: 'Filter sessions', value: query, onChange: setQuery, target, ref: filter }}
      trigger={
        <DotButton
          label={label}
          text={text}
          marks={sessionLabel(session, open).marks}
          bright
          tooltip={text !== session.name && session.name}
          data-session-menu={session.id}
        />
      }
    >
      {/* The actions stay in view below it. */}
      <MenuRadioGroup ref={observeRows} label="Sessions" hideLabel scrolls value={session.id} onChange={choose}>
        {matches.map((item) => (
          <MenuRadioItem
            key={item.id}
            ref={item.id === targetId ? target : undefined}
            value={item.id}
            meta={
              <Text variant="supporting" className="whitespace-nowrap">
                {item.windows.length} {item.windows.length === 1 ? 'window' : 'windows'}
              </Text>
            }
          >
            <Text variant="inherit" mono>
              {item.name}
            </Text>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      {!matches.length && <MenuItem disabled>No matching sessions</MenuItem>}
      <MenuSeparator />
      <MenuItem onClick={() => action('new-session')}>New session</MenuItem>
      {!session.owner && <MenuItem onClick={() => action('rename-session')}>Rename</MenuItem>}
      <MenuItem destructive disabled={sessions.length <= 1} onClick={() => action('kill-session')}>
        Kill
      </MenuItem>
    </Menu>
  );
}

/** A page's actions, shown in the location bar where there is one; else nothing (the page shows its own). */
export function LocationActions({ children }: { children: ReactNode }) {
  const slot = useStore((s) => s.locationActionsSlot);
  return slot && <DotPortal slot={slot}>{children}</DotPortal>;
}
