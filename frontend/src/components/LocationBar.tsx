import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Box, ChevronDown, Cog } from 'lucide-react';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import type { SessionSnapshot } from '../generated/protocol';
import { ladderOf } from '../lib/ladder';
import { FIT, sessionMenuOpen, windowLinks } from '../lib/location';
import { getPrefix, getSessionSort } from '../state/configDefaults';
import { sortSessions } from '../state/sessionMru';
import { runAction } from '../hooks/useKeybindings';
import { SYSTEM_SESSION_TIP } from '../state/sessionNavigation';
import { PAGE_TITLES, sessionPath, type PageRoute } from '../lib/views';
import { Button, ButtonLink } from '../ui/Button';
import { cn } from '../ui/cn';
import { KeyCap } from '../ui/KeyCap';
import { Menu, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator } from '../ui/Menu';
import { Heading, Text } from '../ui/Text';
import { Token } from '../ui/Token';
import { activeLineColor } from '../ui/tokens';
import { Tooltip } from '../ui/Tooltip';
import { useTerminalPalette } from './OodiTheme';
import { useChatMenuState } from './ChatMenu';
import { MultipassButton } from './MultipassButton';
import { WindowTabs, WindowTools } from './WindowControls';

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
  const ladder = useStore(ladderOf);
  const session = useStore((s) => (route ? undefined : s.allSessions.find((item) => item.id === sessionId)));
  const config = useStore((s) => s.config);
  const prefixActive = useStore((s) => s.prefixActive);
  const setActionsSlot = useStore((s) => s.setLocationActionsSlot);
  const palette = useTerminalPalette();
  const prefix = getPrefix(config);
  const active = session?.windows[session.active_window];
  const links = active ? windowLinks(ladder, active.id) : [];
  const chat = useChatMenuState(session);
  const controls =
    route?.page ?? JSON.stringify([!!config?.browser, !!config?.multipass, chat.hasChat || chat.agents.length > 0]);
  const { navRef, fit } = useFit(
    JSON.stringify([
      session?.name,
      session?.runtime.type,
      !!session?.owner,
      active?.id,
      session?.windows.map((w) => [w.name, !!w.zoomed_pane, w.panes.map((p) => [p.agent_status.state, !!p.unread])]),
      links.map((link) => link.label),
      prefix,
    ]),
    controls,
  );
  return (
    <div
      className={cn('flex min-w-0 items-center gap-2 px-2 pointer-coarse:min-h-11', route && 'min-h-9 py-1')}
      style={{ '--btm-tab-line': activeLineColor(palette) } as CSSProperties}
      data-location-bar={route ? 'page' : 'window'}
    >
      <nav aria-label="Location" className="flex min-w-0 flex-1 items-center gap-2">
        <div ref={navRef} className="min-w-0 flex-1" data-location-start>
          <div className="flex w-max items-center gap-2">
            {route ? (
              <Heading level={2} size={4} className="whitespace-nowrap" data-page-title>
                {PAGE_TITLES[route.page]}
              </Heading>
            ) : (
              session && (
                <>
                  <SessionMenu session={session} send={send} maxWidth={fit.session} />
                  {session.owner && (
                    <Tooltip content={SYSTEM_SESSION_TIP}>
                      <Token color="teal" icon={<Cog />}>
                        system
                      </Token>
                    </Tooltip>
                  )}
                  <WindowTabs session={session} send={send} raised maxWidth={fit.tabs} />
                </>
              )
            )}
          </div>
        </div>
        {/* Keep the prefix's room even while hidden. */}
        <span
          className={cn('flex flex-none items-center', !prefixActive && 'invisible')}
          aria-hidden={!prefixActive || undefined}
        >
          <KeyCap keys={prefix} />
        </span>
        {links.length > 0 && (
          <div className="flex flex-none gap-1">
            {links.map(({ label, title, route }) => (
              <ButtonLink
                key={label}
                to={route}
                size="sm"
                className="px-1.5"
                aria-label={`${label} ${title}`}
                tooltip={title}
              >
                <Text variant="inherit" mono>
                  {label}
                </Text>
              </ButtonLink>
            ))}
          </div>
        )}
      </nav>
      {session ? (
        <div role="toolbar" aria-label="Terminal controls" className="flex flex-none items-center gap-1">
          <MultipassButton />
          <WindowTools session={session} send={send} compact={fit.wider.length >= FIT.compact} />
        </div>
      ) : (
        <div ref={setActionsSlot} className="flex flex-none items-center gap-2" data-location-actions />
      )}
    </div>
  );
}

function SessionMenu({ session, send, maxWidth }: { session: SessionSnapshot; send: Send; maxWidth?: number }) {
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
  const sandbox = session.runtime.type === 'multipass';
  const label = sandbox ? `${session.name}, sandboxed` : session.name;
  return (
    <Menu
      label={label}
      className="max-h-[min(--spacing(105),var(--available-height))] w-75"
      open={open}
      onOpenChange={show}
      filter={{ label: 'Filter sessions', value: query, onChange: setQuery, target, ref: filter }}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          icon={sandbox ? <Box /> : undefined}
          aria-label={label}
          tooltip={maxWidth != null ? session.name : undefined}
          data-session-menu={session.id}
        >
          <span className="flex items-center gap-1.5">
            <span className="block truncate" style={{ maxWidth }} data-session-name>
              <Text variant="inherit" mono>
                {session.name}
              </Text>
            </span>
            <ChevronDown aria-hidden />
          </span>
        </Button>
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

interface Fit {
  key: string;
  controls: string;
  /** Measured widths of the wider control rows, indexed by FIT level. */
  wider: number[];
  tabs?: number;
  session?: number;
  navWidth?: number;
}

function refit({ key, controls, wider }: Fit): Fit {
  return { key, controls, wider };
}

/** Follow a focused control only when changing rows removes it. */
function useFitFocus(level: number, applied: number) {
  const lastTool = useRef<string | null>(null);
  const restore = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (applied !== level) return;
    const focus = restore.current;
    restore.current = null;
    if (document.activeElement === document.body) focus?.();
  });
  return (actions: Element, next: number) => {
    const active = document.activeElement;
    if (!active) return;
    if (actions.matches('[role="toolbar"]') && actions.contains(active)) {
      if (next === FIT.compact) lastTool.current = active.getAttribute('aria-label');
      restore.current = () => {
        const label = next === FIT.compact ? 'Tools' : lastTool.current;
        const buttons = [...actions.querySelectorAll<HTMLButtonElement>(':scope > button')];
        (buttons.find((button) => button.getAttribute('aria-label') === label) ?? buttons[0])?.focus();
      };
    } else if ((level === FIT.toolbar) !== (next === FIT.toolbar)) {
      const destination = next === FIT.toolbar ? '[data-pages-view]' : '[data-location-actions]';
      if (active.closest('[data-page-action="tasks-layout"]')) {
        const value = active.getAttribute('data-value');
        restore.current = () => {
          document
            .querySelector<HTMLElement>(`${destination} [data-page-action="tasks-layout"] [data-value="${value}"]`)
            ?.focus();
        };
      }
    }
  };
}

/** Measure the session and tabs or page title without replacing the current controls. */
function useFit(key: string, controls: string) {
  const navRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<Fit>({ key, controls, wider: [] });
  const fit: Fit =
    state.controls === controls && state.key === key
      ? state
      : { key, controls, wider: state.controls === controls ? state.wider : [] };
  const level = fit.wider.length;
  const applied = useStore((s) => s.locationFit);
  const setApplied = useStore((s) => s.setLocationFit);
  const rememberFocus = useFitFocus(level, applied);
  useLayoutEffect(() => () => setApplied(0), [setApplied]);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const observer = new ResizeObserver(() => {
      const width = nav.getBoundingClientRect().width;
      setState((prev) => (prev.navWidth === width ? prev : refit(prev)));
    });
    observer.observe(nav);
    const fontsChanged = () => setState(refit);
    document.fonts.addEventListener('loadingdone', fontsChanged);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', fontsChanged);
    };
  }, []);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    // Portaled page actions follow the store one render later.
    if (applied !== level) {
      setApplied(level);
      return;
    }
    const width = nav.getBoundingClientRect().width;
    if (fit.navWidth != null) {
      if (fit.navWidth !== width) setState(refit(fit));
      return;
    }

    const over = nav.firstElementChild!.getBoundingClientRect().width - width;
    const tabs = nav.querySelector('[aria-label="Windows"]');
    if (fit.tabs == null) {
      const actions = nav.closest('[data-location-bar]')!.querySelector('[role="toolbar"], [data-location-actions]')!;
      const actionWidth = actions.getBoundingClientRect().width;
      // Try wider rows from their measured widths. A trial mount would close Tools.
      const wider = fit.wider.findIndex((size) => over + size - actionWidth <= 0);
      if (wider !== -1) {
        rememberFocus(actions, wider);
        setState({ key, controls, wider: fit.wider.slice(0, wider) });
        return;
      }
      if (
        over > 0 &&
        (level === 0 || (level === FIT.compact && actions.querySelector('[data-page-action="tasks-layout"]')))
      ) {
        rememberFocus(actions, level + 1);
        setState({ key, controls, wider: [...fit.wider, actionWidth] });
        return;
      }
      if (over > 0 && tabs) {
        // Leave room for the window number between two 28px scroll arrows.
        setState({ ...fit, tabs: Math.max(112, Math.floor(tabs.getBoundingClientRect().width - over)) });
        return;
      }
    }
    const name = nav.querySelector('[data-session-name]');
    const session = over > 0 && name ? Math.max(0, Math.floor(name.getBoundingClientRect().width - over)) : undefined;
    setState({ ...fit, navWidth: width, session });
  });
  return { navRef, fit };
}

/** A page's actions, shown in the location bar where there is one; else nothing (the page shows its own). */
export function LocationActions({ children }: { children: ReactNode }) {
  const slot = useStore((s) => s.locationActionsSlot);
  return slot ? createPortal(children, slot) : null;
}
