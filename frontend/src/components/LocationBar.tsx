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
import { FIT, crumbMenu, crumbRoute, locationCrumbs, type Crumb, type StepCrumb } from '../lib/location';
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
  const { navRef, barRef, fit } = useFit(
    JSON.stringify([crumbs.map((crumb) => [crumb.key, crumb.title]), session?.windows.map((w) => w.name)]),
    !!lone,
  );
  const compact = fit.level >= FIT.compact;
  return (
    <HStack
      ref={barRef}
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
        <Breadcrumbs ref={navRef} label={LOCATION_LABEL} separator="›" className="min-w-0 flex-1">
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
                <WindowTabs session={session} send={send} only={plain ?? undefined} maxWidth={fit.tabs ?? undefined} />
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
                  last={index === crumbs.length - 1}
                  titles={index === crumbs.length - 1 || fit.level < FIT.titles}
                  maxWidth={index === crumbs.length - 1 ? fit.last : null}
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
  /** The window tabs' and the last title's widths, once capped. */
  tabs: number | null;
  last: number | null;
}

/** How far the trail's items overrun its width, in pixels. */
function overrun(nav: HTMLElement): number {
  const list = nav.querySelector('ol');
  if (!list) return nav.scrollWidth - nav.clientWidth;
  const items = [...list.children];
  const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
  const needed = items.reduce((sum, item) => sum + item.getBoundingClientRect().width, 0);
  return needed + gap * Math.max(0, items.length - 1) - nav.clientWidth;
}

/**
 * Fits the trail on one line, before paint: from everything shown, whenever the bar's width or `content`
 * changes, it gives up a level (`FIT`) at a time while the trail overruns (Breadcrumbs' list wraps instead).
 * The page's actions follow the store's `locationFit`, so each level is measured once they show it.
 */
function useFit(content: string, lone: boolean) {
  const navRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [, remeasure] = useReducer((n: number) => n + 1, 0);
  const key = `${width}|${content}`;
  const [state, setState] = useState<Fit>({ key: '', level: 0, tabs: null, last: null });
  const fit = state.key === key ? state : { key, level: 0, tabs: null, last: null };
  const applied = useStore((s) => s.locationFit);
  const setApplied = useStore((s) => s.setLocationFit);
  useLayoutEffect(() => {
    if (applied !== fit.level) setApplied(fit.level);
  });
  useLayoutEffect(() => () => setApplied(0), [setApplied]);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const nav = navRef.current;
    if (!bar || !nav) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries)
        if (entry.target === bar) setWidth(Math.round(entry.contentRect.width));
        else remeasure();
    });
    observer.observe(bar);
    observer.observe(nav);
    return () => observer.disconnect();
    // The trail's element changes with `lone`.
  }, [lone]);
  useLayoutEffect(() => {
    const nav = navRef.current;
    // The page's actions show the level next render.
    if (!nav || applied !== fit.level) return;
    const over = overrun(nav);
    if (over <= 0.5 || fit.level >= FIT.last) {
      if (state !== fit) setState(fit);
      return;
    }
    const next = { ...fit, level: fit.level + 1 };
    if (next.level === FIT.tabs) {
      const tabs = nav.querySelector('[data-location-tabs] [aria-label="Windows"]');
      if (tabs) next.tabs = Math.max(64, Math.floor(tabs.getBoundingClientRect().width - over - 1));
      else next.level = FIT.last;
    }
    if (next.level === FIT.last) {
      const title = nav.querySelector('ol > li:last-child [data-crumb-title]');
      if (title) next.last = Math.max(48, Math.floor(title.getBoundingClientRect().width - over - 1));
    }
    setState(next);
  });
  return { navRef, barRef, fit };
}

/** A crumb's tag and title; without `titles`, the title is for screen readers only. */
function CrumbLabel({
  crumb,
  last,
  titles,
  maxWidth,
  session,
}: {
  crumb: StepCrumb;
  last: boolean;
  titles: boolean;
  maxWidth: number | null;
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
          className={`max-w-56 ${crumb.step.mono ? 'btm-mono' : ''} ${titles || !crumb.tag ? '' : 'sr-only'}`}
          style={maxWidth != null ? { maxWidth } : undefined}
          data-crumb-title={last || undefined}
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
