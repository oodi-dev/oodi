import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { LogOut, UserRound, UsersRound } from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { Text } from '@astryxdesign/core/Text';
import type { TeamMe } from '../generated/protocol';
import { signOut } from '../lib/signIn';
import { PHONE_QUERY } from '../lib/touch';
import { useStore } from '../state/store';
import { MemberAvatar } from './MemberAvatar';

/**
 * Who it is, above the items. Names and emails can be long: they scroll, by
 * keyboard too, rather than push the items out of a short window.
 */
function Details({ sheet, children }: { sheet: boolean; children: ReactNode }) {
  const [scrolls, setScrolls] = useState(false);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const observer = new ResizeObserver(() => setScrolls(el.scrollHeight > el.clientHeight));
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Signed in as"
      tabIndex={scrolls ? 0 : undefined}
      className={`wrap-anywhere ${sheet ? '' : 'max-w-72 px-2 py-1'} overflow-y-auto rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--color-accent)`}
      // Leaves 200px for the items, the trigger, and the gaps.
      style={{ maxHeight: 'clamp(2.5rem, calc(var(--btm-viewport-height, 100dvh) - 200px), 9rem)' }}
      data-account-details
    >
      <VStack>{children}</VStack>
    </div>
  );
}

/** Who is signed in (team mode), atop the side nav, with their account's menu. */
export function AccountMenu({ me, closeSurfaces }: { me: TeamMe; closeSurfaces: () => void }) {
  // The rail, not the saved setting: the mobile drawer is expanded either way.
  const { isCollapsed: rail } = useSideNavCollapse();
  const sheet = useMediaQuery(PHONE_QUERY);
  const admin = me.role === 'admin';
  // A focused Members item takes the focus with it when an admin is demoted.
  const firstItem = useRef<HTMLSpanElement>(null);
  const wasAdmin = useRef(admin);
  useLayoutEffect(() => {
    if (wasAdmin.current && !admin && document.activeElement === document.body) {
      // A sheet's row holds its button beside the icon.
      const row = firstItem.current?.closest<HTMLElement>('[role="menuitem"], li');
      (row?.querySelector('button') ?? row)?.focus();
    }
    wasAdmin.current = admin;
  }, [admin]);
  const openSettings = (tab: 'account' | 'members') => {
    closeSurfaces();
    useStore.getState().setSettingsOpen(true, tab);
  };
  return (
    <DropdownMenu
      presentation={sheet ? 'bottom-sheet' : 'popover'}
      menuWidth={220}
      header={
        <Details sheet={sheet}>
          {/* A sheet's title, the trigger's label, names them. */}
          {!sheet && <Text weight="semibold">{me.name}</Text>}
          {me.email && (
            <Text type="supporting" color="secondary">
              {me.email}
            </Text>
          )}
          <Text type="supporting" color="secondary">
            {admin ? 'Admin' : 'Member'}
          </Text>
        </Details>
      }
      renderTrigger={(props) => (
        <Button
          label={`Account: ${me.name}`}
          tooltip={rail && !props['aria-expanded'] ? me.name : undefined}
          variant="ghost"
          className={rail ? 'size-8 rounded-full p-0' : 'min-w-0 flex-1 justify-start px-1'}
          data-account-menu
          {...props}
        >
          {rail ? (
            <MemberAvatar id={me.id} name={me.name} />
          ) : (
            <HStack gap={2} vAlign="center" className="min-w-0">
              <MemberAvatar id={me.id} name={me.name} />
              <span className="truncate">{me.name}</span>
            </HStack>
          )}
        </Button>
      )}
      // IDs keep the rows, and focus, as Members comes and goes.
      items={[
        {
          id: 'account',
          label: 'Account settings',
          icon: (
            <span ref={firstItem} className="inline-flex">
              <Icon icon={UserRound} size="sm" />
            </span>
          ),
          onClick: () => openSettings('account'),
        },
        ...(admin
          ? [
              {
                id: 'members',
                label: 'Members',
                icon: <Icon icon={UsersRound} size="sm" />,
                onClick: () => openSettings('members'),
              },
            ]
          : []),
        { type: 'divider' },
        {
          id: 'sign-out',
          label: 'Sign out',
          icon: <Icon icon={LogOut} size="sm" />,
          onClick: () => void signOut(),
        },
      ]}
    />
  );
}
