import { useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type ReactNode } from 'react';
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
import { FIT, fitAncestors, crumbMenu, crumbRoute, locationCrumbs, type Crumb, type StepCrumb } from '../lib/location';
import { entryBuilder, type GoToState } from '../lib/goTo';
import { openPlace } from '../lib/openPlace';
import { shapeDot } from '../lib/stateShapes';
import { keyText, viewBinds } from '../lib/viewKeys';
import { getPrefix } from '../state/configDefaults';
import { SYSTEM_SESSION_TIP } from '../state/sessionNavigation';
import type { PageRoute } from '../lib/views';
import { activeLineColor } from '../lib/astryx-theme';
import { useTerminalPalette } from './OodiTheme';
import { KeyCap } from './KeyHint';
import { RouterLink } from './RouterLink';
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
  const { navRef, fit } = useFit(
    JSON.stringify([
      crumbs.map((crumb) => [crumb.key, crumb.title, crumb.kind === 'step' && crumb.tag]),
      session?.windows.map((w) => w.name),
      prefix,
      config?.browser,
    ]),
    !!lone,
  );
  const compact = fit.level >= FIT.compact;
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
  level: number;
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

/** Fit titles afresh at each control size. Portaled page actions follow the store one render later. */
function useFit(key: string, lone: boolean) {
  const navRef = useRef<HTMLElement>(null);
  const [, remeasure] = useReducer((n: number) => n + 1, 0);
  const [state, setState] = useState<Fit>({ key: '', level: 0 });
  const fit: Fit = state.key === key ? state : { key, level: 0 };
  const applied = useStore((s) => s.locationFit);
  const setApplied = useStore((s) => s.setLocationFit);
  useLayoutEffect(() => {
    if (applied !== fit.level) setApplied(fit.level);
  });
  useLayoutEffect(() => () => setApplied(0), [setApplied]);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const observer = new ResizeObserver(() => remeasure());
    observer.observe(nav);
    return () => observer.disconnect();
    // The trail's element changes with `lone`.
  }, [lone]);
  useLayoutEffect(() => {
    const nav = navRef.current;
    // The page's actions show the level next render.
    if (!nav || applied !== fit.level) return;
    const width = nav.getBoundingClientRect().width;
    // Actions can appear or change width without a bar resize.
    if (fit.navWidth != null && fit.navWidth !== width) {
      setState({ key, level: 0 });
      return;
    }
    const list = nav.querySelector('ol');
    const over = list ? list.getBoundingClientRect().width - width : nav.scrollWidth - nav.clientWidth;
    if (over <= 0 || fit.level >= FIT.last) {
      if (fit.navWidth == null) setState({ ...fit, navWidth: width });
      return;
    }
    if (!fit.titles) {
      const titles = ancestors(nav);
      if (titles.length) {
        const widths = fitAncestors(titles, over);
        // Keep the task readable when folding the window tools can recover it.
        if (widths.task === 0 && fit.level < FIT.compact && nav.closest('[data-location-bar="window"]'))
          setState({ key, level: FIT.compact });
        else setState({ ...fit, titles: widths });
        return;
      }
    }
    const next: Fit = { key, level: fit.level + 1, tabs: fit.tabs };
    if (next.level >= FIT.tabs) next.titles = fit.titles;
    if (next.level === FIT.tabs) {
      const tabs = nav.querySelector('[data-location-tabs] [aria-label="Windows"]');
      if (tabs) next.tabs = Math.max(64, Math.floor(tabs.getBoundingClientRect().width - over - 1));
      else next.level = FIT.last;
    }
    if (next.level === FIT.last) {
      // Once tabs are at minimum width, shorten the session without losing its only label.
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
    }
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
      <Text type="inherit" maxLines={1} className={crumb.step.mono ? 'btm-mono' : undefined}>
        {crumb.title || crumb.tag}
      </Text>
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
      {menu.all && <DropdownMenuItem label={`${menu.all.label}…`} onClick={() => navigate(menu.all!.route)} />}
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
