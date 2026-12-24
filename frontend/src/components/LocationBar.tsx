import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Button } from '@astryxdesign/core/Button';
import {
  DropdownMenu,
  DropdownMenuDivider,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@astryxdesign/core/DropdownMenu';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Token } from '@astryxdesign/core/Token';
import { Box, Cog } from 'lucide-react';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import type { SessionSnapshot } from '../generated/protocol';
import { ladderOf } from '../lib/ladder';
import { FIT, sessionMenuOpen, windowLinks } from '../lib/location';
import { openedSession } from '../lib/recent';
import { getPrefix, getSessionSort } from '../state/configDefaults';
import { sortSessions } from '../state/sessionMru';
import { runAction } from '../hooks/useKeybindings';
import { SYSTEM_SESSION_TIP } from '../state/sessionNavigation';
import { PAGE_TITLES, sessionPath, type PageRoute } from '../lib/views';
import { activeLineColor } from '../lib/astryx-theme';
import { useTerminalPalette } from './OodiTheme';
import { KeyCap } from './KeyHint';
import { RouterLink } from './RouterLink';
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
    <HStack
      gap={2}
      paddingInline={2}
      paddingBlock={route ? 1 : 0}
      vAlign="center"
      className={route ? 'min-w-0 min-h-9' : 'min-w-0'}
      style={{ '--btm-tab-line': activeLineColor(palette) } as CSSProperties}
      data-location-bar={route ? 'page' : 'window'}
    >
      <HStack as="nav" aria-label="Location" gap={2} vAlign="center" className="min-w-0 flex-1">
        <div ref={navRef} className="min-w-0 flex-1" data-location-start>
          <HStack gap={2} vAlign="center" className="w-max">
            {route ? (
              <Heading level={4} accessibilityLevel={2} textWrap="nowrap" data-page-title>
                {PAGE_TITLES[route.page]}
              </Heading>
            ) : (
              session && (
                <>
                  <SessionMenu session={session} send={send} maxWidth={fit.session} />
                  {session.owner && (
                    <Token label="system" size="sm" color="teal" icon={<Cog />} description={SYSTEM_SESSION_TIP} />
                  )}
                  <WindowTabs session={session} send={send} maxWidth={fit.tabs} />
                </>
              )
            )}
          </HStack>
        </div>
        {/* Keep the prefix's room even while hidden. */}
        <HStack
          as="span"
          vAlign="center"
          className={prefixActive ? 'flex-none' : 'invisible flex-none'}
          aria-hidden={!prefixActive || undefined}
        >
          <KeyCap keys={prefix} />
        </HStack>
        {links.length > 0 && (
          <HStack gap={1} className="flex-none">
            {links.map(({ label, title, route }) => (
              <Button
                key={label}
                as={RouterLink}
                href={route}
                size="sm"
                className="px-1.5"
                label={`${label} ${title}`}
                tooltip={title}
              >
                <span className="btm-mono">{label}</span>
              </Button>
            ))}
          </HStack>
        )}
      </HStack>
      {session ? (
        <HStack gap={1} vAlign="center" role="toolbar" aria-label="Terminal controls" className="flex-none">
          <MultipassButton />
          <WindowTools session={session} send={send} compact={fit.wider.length >= FIT.compact} />
        </HStack>
      ) : (
        <HStack ref={setActionsSlot} gap={2} vAlign="center" className="flex-none" data-location-actions />
      )}
    </HStack>
  );
}

function SessionMenu({ session, send, maxWidth }: { session: SessionSnapshot; send: Send; maxWidth?: number }) {
  const navigate = useNavigate();
  const sessions = useStore((s) => s.allSessions);
  const sort = useStore((s) => getSessionSort(s.config));
  const [query, setQuery] = useState('');
  const filter = useRef<HTMLInputElement>(null);
  const target = useRef<HTMLElement>(null);
  const opening = useRef(false);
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
    openedSession(picked.id, active ?? null);
    navigate(sessionPath(picked));
  };
  const action = (name: string) =>
    runAction(name, session.id, send, (name) => navigate(`/s/${encodeURIComponent(name)}`));
  const sandbox = session.runtime.type === 'multipass';
  return (
    <DropdownMenu
      button={{
        label: sandbox ? `${session.name}, sandboxed` : session.name,
        variant: 'ghost',
        size: 'sm',
        icon: sandbox ? <Box /> : undefined,
        tooltip: maxWidth != null ? session.name : undefined,
        children: (
          <span className="btm-mono block truncate" style={{ maxWidth }} data-session-name>
            {session.name}
          </span>
        ),
        'data-session-menu': session.id,
      }}
      menuWidth={300}
      menuMaxHeight={420}
      onOpenChange={(open) => {
        opening.current = open;
        if (!open) setQuery('');
      }}
      onFocus={() => {
        // Astryx initially focuses the menu or its first row. Start typing in the filter.
        if (!opening.current) return;
        opening.current = false;
        filter.current?.focus();
        target.current?.scrollIntoView({ block: 'nearest' });
      }}
      header={
        <TextInput
          ref={filter}
          size="sm"
          label="Filter sessions"
          isLabelHidden
          placeholder="Filter sessions"
          startIcon="search"
          value={query}
          onChange={setQuery}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown' || event.key === 'Enter') {
              event.preventDefault();
              if (event.key === 'Enter') target.current?.click();
              else target.current?.focus();
            }
          }}
        />
      }
    >
      {/* Keep the actions inside the menu for arrow keys, outside the scrolling group. */}
      <DropdownMenuRadioGroup
        ref={observeRows}
        label="Sessions"
        value={session.id}
        onChange={choose}
        className="min-h-0 overflow-y-auto overscroll-contain"
      >
        {matches.map((item) => (
          <DropdownMenuRadioItem
            key={item.id}
            ref={item.id === targetId ? target : undefined}
            value={item.id}
            label={
              <Text type="inherit" maxLines={1} className="btm-mono max-w-56">
                {item.name}
              </Text>
            }
            endContent={
              <Text type="supporting" color="secondary" textWrap="nowrap">
                {item.windows.length} {item.windows.length === 1 ? 'window' : 'windows'}
              </Text>
            }
          />
        ))}
      </DropdownMenuRadioGroup>
      {!matches.length && <DropdownMenuItem label="No matching sessions" isDisabled />}
      <DropdownMenuDivider />
      <DropdownMenuItem label="New session" onClick={() => action('new-session')} />
      {!session.owner && <DropdownMenuItem label="Rename" onClick={() => action('rename-session')} />}
      <DropdownMenuItem
        label="Kill"
        variant="destructive"
        isDisabled={sessions.length <= 1}
        onClick={() => action('kill-session')}
      />
    </DropdownMenu>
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
    if (fit.tabs == null) return;
    const tabs = navRef.current?.querySelector('[aria-label="Windows"]');
    if (!tabs) return;
    // Measuring at natural width resets scrolling even if the same cap returns.
    // After TabList reveals the selection, give keyboard focus priority.
    const observer = new ResizeObserver(() => {
      const target = tabs.querySelector('button:focus') ?? tabs.querySelector('[aria-current="true"]');
      target?.scrollIntoView({ inline: 'start', block: 'nearest', behavior: 'instant' });
    });
    observer.observe(tabs);
    return () => observer.disconnect();
  }, [fit.tabs]);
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
