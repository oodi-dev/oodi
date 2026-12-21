import { useMemo, type CSSProperties, type ReactNode } from 'react';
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
import { crumbMenu, crumbRoute, locationCrumbs, type Crumb } from '../lib/location';
import { entryBuilder, type GoToState } from '../lib/goTo';
import { openPlace } from '../lib/openPlace';
import { shapeDot } from '../lib/stateShapes';
import { keyText, viewBinds } from '../lib/viewKeys';
import { getPrefix } from '../state/configDefaults';
import { SYSTEM_SESSION_TIP } from '../state/sessionNavigation';
import type { AgentsRoute } from '../lib/views';
import { activeLineColor } from '../lib/astryx-theme';
import { useTerminalPalette } from './OodiTheme';
import { KeyCap } from './KeyHint';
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
  route: AgentsRoute | null;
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
  const view = route ? 'agents' : 'panes';
  const binds = viewBinds(config, view);
  const prefix = getPrefix(config);
  const upKey = binds.find((bind) => bind.action === 'parent')?.key;
  return (
    <HStack
      gap={2}
      paddingInline={2}
      vAlign="center"
      className="@container min-h-10 min-w-0"
      // The current window tab's underline matches the active pane's line.
      style={{ '--btm-tab-line': activeLineColor(palette) } as CSSProperties}
      data-location-bar
    >
      <Breadcrumbs label={LOCATION_LABEL} separator="›" className="min-w-0 flex-1">
        {crumbs.map((crumb, index) =>
          crumb.kind === 'step' && crumb.tabs && session ? (
            // A plain session's windows, as tabs, as tmux's status line shows them.
            <BreadcrumbItem key="tabs" isCurrent={false} data-location-tabs>
              <WindowTabs
                session={session}
                send={send}
                only={plain ?? undefined}
                role="group"
                className="max-w-[50cqw]"
              />
            </BreadcrumbItem>
          ) : (
            <BreadcrumbItem
              key={crumb.key}
              isCurrent={index === crumbs.length - 1}
              menuSize="sm"
              data-location-crumb={crumb.key}
              menu={
                <CrumbMenuItems
                  ladder={ladder}
                  crumbs={crumbs}
                  index={index}
                  page={route?.tab ?? null}
                  upKey={upKey ? { prefix, key: keyText(upKey) } : null}
                  send={send}
                />
              }
            >
              <CrumbLabel crumb={crumb} current={index === crumbs.length - 1} session={session} />
            </BreadcrumbItem>
          ),
        )}
      </Breadcrumbs>
      {session?.owner && (
        <Token label="system" size="sm" color="teal" icon={<Cog />} description={SYSTEM_SESSION_TIP} />
      )}
      {prefixActive && <KeyCap keys={prefix} />}
      {session ? (
        <HStack gap={1} vAlign="center" role="toolbar" aria-label="Terminal controls" className="flex-none">
          <MultipassButton />
          <WindowTools session={session} send={send} />
        </HStack>
      ) : (
        // Pages' actions, portaled in by `LocationActions`.
        <HStack ref={setActionsSlot} gap={2} vAlign="center" className="flex-none" data-location-actions />
      )}
    </HStack>
  );
}

/** A crumb's tag and title; titles of steps above the last one go to screen readers only where the bar is tight. */
function CrumbLabel({ crumb, current, session }: { crumb: Crumb; current: boolean; session: SessionSnapshot | null }) {
  if (crumb.kind === 'page')
    return (
      <span className="whitespace-nowrap" data-agents-title>
        {crumb.title}
      </span>
    );
  const sandboxed = crumb.step.place.kind === 'session' && session?.runtime.type === 'multipass';
  return (
    <HStack as="span" gap={1.5} vAlign="center" className="min-w-0">
      {sandboxed && <Icon icon={Box} size="sm" color="secondary" label="Sandboxed" />}
      {crumb.tag && (
        <Text type="supporting" color="secondary" className="btm-mono flex-none whitespace-nowrap">
          {crumb.tag}
        </Text>
      )}
      {crumb.title && (
        <span
          className={`max-w-56 truncate ${crumb.step.mono ? 'btm-mono' : ''} ${current || !crumb.tag ? '' : '@max-4xl:sr-only'}`}
        >
          {crumb.title}
        </span>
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
      <Text type="supporting" color="secondary" className="whitespace-nowrap">
        {state?.label ?? text}
      </Text>
    </HStack>
  );
}

function ItemLabel({ crumb }: { crumb: Crumb }) {
  if (crumb.kind === 'page') return <>{crumb.title}</>;
  return (
    <HStack as="span" gap={2} vAlign="center" className="min-w-0">
      {crumb.tag && (
        <Text type="supporting" color="secondary" className="btm-mono min-w-10 flex-none">
          {crumb.tag}
        </Text>
      )}
      <span className={`truncate ${crumb.step.mono ? 'btm-mono' : ''}`}>{crumb.title || crumb.tag}</span>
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
  page: AgentsRoute['tab'] | null;
  upKey: { prefix: string; key: string } | null;
  send: (message: ClientMessage) => void;
}) {
  const navigate = useNavigate();
  const crumb = crumbs[index];
  const menu = crumbMenu(ladder, crumbs, index);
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
    if (!item) return;
    if (item.kind === 'page') navigate(crumbRoute(item, page));
    else openPlace(ladder, item.step, send, navigate, crumbRoute(item, page));
  };
  const endOf = (item: Crumb): ReactNode => {
    if (item.kind === 'page') return null;
    const place = item.step.place;
    if (place.kind === 'session')
      return <ItemEnd state={null} text={plural(ladder.plainWindows(place.id).length, 'window')} />;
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
                  <span>{menu.up.label}</span>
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
