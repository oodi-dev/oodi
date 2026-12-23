import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Breadcrumbs, BreadcrumbItem } from '@astryxdesign/core/Breadcrumbs';
import {
  DropdownMenuDivider,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@astryxdesign/core/DropdownMenu';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/Layout';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { Icon } from '@astryxdesign/core/Icon';
import { Token } from '@astryxdesign/core/Token';
import { Box, Cog } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../state/store';
import type { ClientMessage } from '../protocol/messages';
import type { SessionSnapshot } from '../generated/protocol';
import { ladderOf, type Ladder } from '../lib/ladder';
import {
  FIT,
  fitAncestors,
  titleSavings,
  crumbMenu,
  crumbRoute,
  locationCrumbs,
  type Crumb,
  type StepCrumb,
} from '../lib/location';
import { entryBuilder, type GoToState } from '../lib/goTo';
import { openPlace } from '../lib/openPlace';
import { shapeDot } from '../lib/stateShapes';
import { keyText, viewBinds } from '../lib/viewKeys';
import { getPrefix } from '../state/configDefaults';
import { runAction } from '../hooks/useKeybindings';
import { SYSTEM_SESSION_TIP } from '../state/sessionNavigation';
import type { PageRoute } from '../lib/views';
import { activeLineColor } from '../lib/astryx-theme';
import { useTerminalPalette } from './OodiTheme';
import { KeyCap } from './KeyHint';
import { RouterLink } from './RouterLink';
import { useChatMenuState } from './ChatMenu';
import { MultipassButton } from './MultipassButton';
import { WindowTabs, WindowTools } from './WindowControls';

/** The trail's landmark name, which keys and tests find it by. */
export const LOCATION_LABEL = 'Location';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The location bar, on top of the main area on desktop: the trail of where you are, each step a menu of its
 * siblings and up a level, then a window's tools or a page's actions (which pages portal in through
 * `LocationActions`). Phones and narrow screens keep their footers instead.
 */
export function LocationBar({
  route,
  sessionId,
  paneId,
  send,
}: {
  /** The page shown, or null in a window. */
  route: PageRoute | null;
  /** The window's session and its shown pane. */
  sessionId: string | null;
  paneId: string | null;
  send: (message: ClientMessage) => void;
}) {
  const slices = useStore(
    useShallow((s) => ({
      epics: s.epics,
      tasks: s.tasks,
      workspaces: s.workspaces,
      allSessions: s.allSessions,
      agentPanes: s.agentPanes,
    })),
  );
  const config = useStore((s) => s.config);
  const prefixActive = useStore((s) => s.prefixActive);
  const setActionsSlot = useStore((s) => s.setLocationActionsSlot);
  const palette = useTerminalPalette();
  const ladder = ladderOf(slices);
  const crumbs = useMemo(() => locationCrumbs(ladder, route, paneId), [ladder, route, paneId]);
  const session = route ? null : (slices.allSessions.find((s) => s.id === sessionId) ?? null);
  const plain = useMemo(
    () => (session ? new Set(ladder.plainWindows(session.id).map((step) => String(step.place.id))) : null),
    [ladder, session],
  );
  const view = route ? 'pages' : 'windows';
  const binds = viewBinds(config, view);
  const prefix = getPrefix(config);
  const upKey = binds.find((bind) => bind.action === 'parent')?.key;
  const menuOf = (index: number) => (
    <CrumbMenuItems
      ladder={ladder}
      crumbs={crumbs}
      index={index}
      page={route?.page ?? null}
      upKey={index === crumbs.length - 1 && upKey ? { prefix, key: keyText(upKey) } : null}
      send={send}
    />
  );
  const lone = crumbs.length === 1 && crumbs[0].kind === 'page' ? crumbs[0] : null;
  const chat = useChatMenuState(session ?? undefined);
  const controls =
    route?.page ?? JSON.stringify([!!config?.browser, !!config?.multipass, chat.hasChat || chat.agents.length > 0]);
  const tabs = crumbs.some((crumb) => crumb.kind === 'step' && crumb.tabs)
    ? session?.windows.filter((w) => plain?.has(w.id))
    : null;
  const { navRef, fit } = useFit(
    JSON.stringify([
      crumbs.map((crumb) => [crumb.key, crumb.title, crumb.kind === 'step' && crumb.tag]),
      tabs?.map((w) => [w.name, !!w.zoomed_pane, w.panes.map((p) => [p.agent_status.state, !!p.unread])]),
      prefix,
    ]),
    controls,
    !!lone,
  );
  const compact = fit.wider.length >= FIT.compact;
  return (
    <HStack
      gap={2}
      paddingInline={2}
      paddingBlock={route ? 1 : 0}
      vAlign="center"
      className={route ? 'min-w-0 min-h-9' : 'min-w-0'}
      // The current window tab's underline matches the active pane's line.
      style={{ '--btm-tab-line': activeLineColor(palette) } as CSSProperties}
      data-location-bar={route ? 'page' : 'window'}
    >
      {lone ? (
        <HStack ref={navRef} as="nav" aria-label={LOCATION_LABEL} vAlign="center" className="min-w-0 flex-1">
          <Heading level={4} accessibilityLevel={2} textWrap="nowrap" data-page-title>
            {lone.title}
          </Heading>
        </HStack>
      ) : (
        <Breadcrumbs
          ref={navRef}
          label={LOCATION_LABEL}
          separator="›"
          className="min-w-0 flex-1 [&>ol]:w-max [&>ol]:flex-nowrap!"
        >
          {crumbs.map((crumb, index) =>
            crumb.kind === 'page' ? (
              <BreadcrumbItem key={crumb.key} href={crumb.route} as={RouterLink} data-location-crumb={crumb.key}>
                <Text type="inherit" textWrap="nowrap" data-page-title>
                  {crumb.title}
                </Text>
              </BreadcrumbItem>
            ) : crumb.tabs && session ? (
              // A plain session's windows, as tabs, as tmux's status line shows them.
              <BreadcrumbItem key="tabs" isCurrent={false} data-location-tabs>
                <WindowTabs session={session} send={send} only={plain ?? undefined} maxWidth={fit.tabs} />
              </BreadcrumbItem>
            ) : (
              <BreadcrumbItem
                key={crumb.key}
                isCurrent={index === crumbs.length - 1}
                menuSize="sm"
                data-location-crumb={crumb.key}
                menu={menuOf(index)}
              >
                <CrumbLabel
                  crumb={crumb}
                  maxWidth={index === crumbs.length - 1 ? fit.last : fit.titles?.[crumb.step.place.kind]}
                  session={session}
                />
              </BreadcrumbItem>
            ),
          )}
        </Breadcrumbs>
      )}
      {session?.owner && (
        <Token label="system" size="sm" color="teal" icon={<Cog />} description={SYSTEM_SESSION_TIP} />
      )}
      {/* Its room is kept, so the trail doesn't move when the prefix is pressed. */}
      <HStack
        as="span"
        vAlign="center"
        className={prefixActive ? 'flex-none' : 'invisible flex-none'}
        aria-hidden={!prefixActive || undefined}
      >
        <KeyCap keys={prefix} />
      </HStack>
      {session ? (
        <HStack gap={1} vAlign="center" role="toolbar" aria-label="Terminal controls" className="flex-none">
          <MultipassButton />
          <WindowTools session={session} send={send} compact={compact} />
        </HStack>
      ) : (
        // Pages' actions, portaled in by `LocationActions`.
        <HStack ref={setActionsSlot} gap={2} vAlign="center" className="flex-none" data-location-actions />
      )}
    </HStack>
  );
}

interface Fit {
  key: string;
  controls: string;
  /** Measured widths of the wider control rows, indexed by FIT level. */
  wider: number[];
  /** Zero leaves the title in the accessible name only. */
  titles?: Record<string, number>;
  tabs?: number;
  last?: number;
  navWidth?: number;
}

/** Measure tagged ancestors with their gap. Sessions have no tag to fall back on. */
function ancestors(nav: HTMLElement) {
  return [...nav.querySelectorAll<HTMLElement>('ol > li:not(:last-child) [data-crumb-title]')]
    .filter((el) => el.dataset.crumbTitle !== 'session')
    .map((el) => ({
      kind: el.dataset.crumbTitle!,
      width: el.getBoundingClientRect().width,
      gap: parseFloat(getComputedStyle(el.parentElement!).columnGap) || 0,
    }));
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

/** Measure the uncapped trail without replacing the current controls. */
function useFit(key: string, controls: string, lone: boolean) {
  const navRef = useRef<HTMLElement>(null);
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
  }, [lone]);
  useLayoutEffect(() => {
    if (fit.tabs == null) return;
    const tabs = navRef.current?.querySelector('[data-location-tabs] [aria-label="Windows"]');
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
    const trail = nav.querySelector('ol, [data-page-title]');
    const over = (trail?.getBoundingClientRect().width ?? 0) - width;
    if (!fit.titles && fit.tabs == null && fit.last == null) {
      const actions = nav.parentElement!.querySelector('[role="toolbar"], [data-location-actions]')!;
      const actionWidth = actions.getBoundingClientRect().width;
      const titles = ancestors(nav);
      const { tagsOnly, withTitle } = titleSavings(titles);
      // Try wider rows from their measured widths. A trial mount would close Tools.
      const wider = fit.wider.findIndex((size, i) => over + size - actionWidth <= (i === 0 ? withTitle : tagsOnly));
      if (wider !== -1) {
        rememberFocus(actions, wider);
        setState({ key, controls, wider: fit.wider.slice(0, wider) });
        return;
      }
      if (
        (level === 0 && over > withTitle) ||
        (level === FIT.compact && over > tagsOnly && actions.querySelector('[data-page-action="tasks-layout"]'))
      ) {
        rememberFocus(actions, level + 1);
        setState({ key, controls, wider: [...fit.wider, actionWidth] });
        return;
      }
      if (over > 0 && titles.length) {
        // After compacting, shorten a long current title to keep one ancestor readable.
        const last = nav.querySelector('ol > li:last-child [data-crumb-title]')?.getBoundingClientRect().width ?? 0;
        const need = Math.ceil(over - withTitle);
        const shrink = need > 0 && last - need >= 96 ? need : 0;
        setState({ ...fit, titles: fitAncestors(titles, over - shrink), last: shrink ? last - shrink : undefined });
        return;
      }
    }
    if (over <= 0 || fit.last != null) {
      setState({ ...fit, navWidth: width });
      return;
    }
    const tabs = nav.querySelector('[data-location-tabs] [aria-label="Windows"]');
    if (tabs && fit.tabs == null) {
      // Leave room for the window number between two 28px scroll arrows.
      setState({ ...fit, tabs: Math.max(112, Math.floor(tabs.getBoundingClientRect().width - over - 1)) });
      return;
    }
    // Once tabs are at minimum width, shorten the session without losing its only label.
    const next = { ...fit, navWidth: width };
    let remaining = over;
    const session = nav.querySelector('[data-crumb-title="session"]');
    if (session) {
      const width = session.getBoundingClientRect().width;
      const shrink = Math.min(Math.max(0, width - 64), Math.ceil(remaining));
      next.titles = { session: width - shrink };
      remaining -= shrink;
    }
    const title = nav.querySelector('ol > li:last-child [data-crumb-title]');
    if (title && remaining > 0)
      next.last = Math.max(48, Math.floor(title.getBoundingClientRect().width - remaining - 1));
    setState(next);
  });
  return { navRef, fit };
}

function CrumbLabel({
  crumb,
  maxWidth,
  session,
}: {
  crumb: StepCrumb;
  maxWidth?: number;
  session: SessionSnapshot | null;
}) {
  const sandboxed = crumb.step.place.kind === 'session' && session?.runtime.type === 'multipass';
  return (
    <HStack as="span" gap={1.5} vAlign="center" className="min-w-0">
      {sandboxed && <Icon icon={Box} size="sm" color="secondary" label="Sandboxed" />}
      {crumb.tag && (
        <Text type="supporting" color="secondary" textWrap="nowrap" className="btm-mono flex-none">
          {crumb.tag}
        </Text>
      )}
      {crumb.title && (
        <Text
          type="inherit"
          maxLines={1}
          className={`max-w-56 ${crumb.step.mono ? 'btm-mono' : ''} ${maxWidth === 0 ? 'sr-only' : ''}`}
          style={maxWidth ? { maxWidth } : undefined}
          data-crumb-title={crumb.step.place.kind}
        >
          {crumb.title}
          {crumb.context && <span className="sr-only"> {crumb.context}</span>}
        </Text>
      )}
    </HStack>
  );
}

/** A step's state, as Go to shows it, or a session's window count. */
function ItemEnd({ state, text }: { state: GoToState | null; text?: string }) {
  if (!state && !text) return null;
  return (
    <HStack as="span" gap={1.5} vAlign="center">
      {state && <StatusDot {...shapeDot(state.shape)} label={state.label} aria-hidden />}
      <Text type="supporting" color="secondary" textWrap="nowrap">
        {state?.label ?? text}
      </Text>
    </HStack>
  );
}

function ItemLabel({ crumb }: { crumb: StepCrumb }) {
  return (
    <HStack as="span" gap={2} vAlign="center" className="min-w-0">
      {crumb.tag && (
        <Text type="supporting" color="secondary" className="btm-mono min-w-10 flex-none">
          {crumb.tag}
        </Text>
      )}
      {crumb.title && (
        <span className="flex min-w-0 flex-col">
          <Text type="inherit" maxLines={1} className={crumb.step.mono ? 'btm-mono' : undefined}>
            {crumb.title}
          </Text>
          {crumb.context && (
            <Text type="supporting" color="secondary" maxLines={1} className="btm-mono">
              {crumb.context}
            </Text>
          )}
        </span>
      )}
    </HStack>
  );
}

/** A crumb's menu: its siblings (the crumb checked), its kind's page, and up a level. */
function CrumbMenuItems({
  ladder,
  crumbs,
  index,
  page,
  upKey,
  send,
}: {
  ladder: Ladder;
  crumbs: Crumb[];
  index: number;
  page: PageRoute['page'] | null;
  upKey: { prefix: string; key: string } | null;
  send: (message: ClientMessage) => void;
}) {
  const navigate = useNavigate();
  const crumb = crumbs[index];
  const menu = crumbMenu(ladder, crumbs, index);
  if (!menu) return null;
  const { epics, tasks, workspaces, allSessions, agentPanes } = useStore.getState();
  const { all } = menu;
  const place = crumb.kind === 'step' ? crumb.step.place : null;
  const session = place?.kind === 'session' ? allSessions.find((s) => s.id === place.id) : null;
  const sessionAction = (action: string) => {
    if (session) runAction(action, session.id, send, (name) => navigate(`/s/${encodeURIComponent(name)}`));
  };
  const entry = entryBuilder(ladder, {
    epics,
    tasks,
    workspaces,
    sessions: allSessions,
    agentPanes,
    memberNames: new Map(),
  });
  const choose = (key: string) => {
    const item = menu.items.find((item) => item.key === key);
    if (item) openPlace(ladder, item.step, send, navigate, crumbRoute(item, page));
  };
  const endOf = (item: StepCrumb): ReactNode => {
    const place = item.step.place;
    if (place.kind === 'session') {
      const windows = allSessions.find((s) => s.id === place.id)?.windows.length ?? 0;
      return <ItemEnd state={null} text={plural(windows, 'window')} />;
    }
    return <ItemEnd state={entry(place)?.state ?? null} />;
  };
  return (
    <>
      <DropdownMenuGroup title={menu.title || undefined}>
        <DropdownMenuRadioGroup label={menu.title || 'Places'} value={crumb.key} onChange={choose}>
          {menu.items.map((item) => (
            <DropdownMenuRadioItem
              key={item.key}
              value={item.key}
              label={<ItemLabel crumb={item} />}
              endContent={endOf(item)}
            />
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
      {all && (
        <DropdownMenuItem
          label={`${all.label}…`}
          onClick={() => ('query' in all ? useStore.getState().setGoToOpen(true, all.query) : navigate(all.route))}
        />
      )}
      {session && (
        <>
          <DropdownMenuDivider />
          <DropdownMenuItem label="New session" onClick={() => sessionAction('new-session')} />
          {!session.owner && <DropdownMenuItem label="Rename" onClick={() => sessionAction('rename-session')} />}
          <DropdownMenuItem
            label="Kill"
            variant="destructive"
            isDisabled={allSessions.length <= 1}
            onClick={() => sessionAction('kill-session')}
          />
        </>
      )}
      {menu.up && (
        <>
          <DropdownMenuDivider />
          <DropdownMenuGroup title="Up a level">
            <DropdownMenuItem
              label={
                <HStack as="span" gap={2} vAlign="center">
                  {menu.up.tag && (
                    <Text type="supporting" color="secondary" className="btm-mono min-w-10">
                      {menu.up.tag}
                    </Text>
                  )}
                  <Text type="inherit">{menu.up.label}</Text>
                </HStack>
              }
              endContent={
                upKey ? (
                  <HStack as="span" gap={1} vAlign="center">
                    <KeyCap keys={upKey.prefix} />
                    <KeyCap keys={upKey.key} />
                  </HStack>
                ) : undefined
              }
              onClick={() => navigate(menu.up!.route)}
            />
          </DropdownMenuGroup>
        </>
      )}
    </>
  );
}

/** A page's actions, shown in the location bar where there is one; else nothing (the page shows its own). */
export function LocationActions({ children }: { children: ReactNode }) {
  const slot = useStore((s) => s.locationActionsSlot);
  return slot ? createPortal(children, slot) : null;
}
