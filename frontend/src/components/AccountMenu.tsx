import { useLayoutEffect, useRef } from 'react';
import { LogOut, UserRound, UsersRound } from 'lucide-react';
import type { TeamMe } from '../generated/protocol';
import { signOut } from '../lib/signIn';
import { PHONE_QUERY } from '../lib/touch';
import { useStore } from '../state/store';
import { Button, IconButton } from '../ui/Button';
import { cn } from '../ui/cn';
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu';
import { ScrollArea } from '../ui/ScrollArea';
import { useRail } from '../ui/SideNav';
import { Text } from '../ui/Text';
import { useMediaQuery } from '../ui/useMediaQuery';
import { MemberAvatar } from './MemberAvatar';

/** Who is signed in (team mode), atop the side nav, with their account's menu. */
export function AccountMenu({ me, closeSurfaces }: { me: TeamMe; closeSurfaces: () => void }) {
  // The rail, not the saved setting: the mobile drawer is expanded either way.
  const rail = useRail();
  const sheet = useMediaQuery(PHONE_QUERY);
  const admin = me.role === 'admin';
  // A focused Members item takes the focus with it when an admin is demoted.
  const firstItem = useRef<HTMLDivElement>(null);
  const wasAdmin = useRef(admin);
  useLayoutEffect(() => {
    if (wasAdmin.current && !admin && document.activeElement?.matches('body, [role="menu"]'))
      firstItem.current?.focus();
    wasAdmin.current = admin;
  }, [admin]);
  const openSettings = (tab: 'account' | 'members') => {
    closeSurfaces();
    useStore.getState().setSettingsOpen(true, tab);
  };
  const label = `Account: ${me.name}`;
  const avatar = <MemberAvatar id={me.id} name={me.name} />;
  return (
    <Menu
      label={label}
      className="w-55"
      header={
        // Long ones scroll, by keyboard too, and leave the items their room in a short window.
        <ScrollArea
          label="Signed in as"
          className="max-h-[clamp(--spacing(10),calc(var(--btm-viewport-height,100dvh)-(--spacing(50))),--spacing(36))] wrap-anywhere"
          data-account-details
        >
          {/* A sheet's title names them. */}
          {!sheet && (
            <Text as="div" weight="semibold">
              {me.name}
            </Text>
          )}
          {me.email && (
            <Text as="div" variant="supporting">
              {me.email}
            </Text>
          )}
          <Text as="div" variant="supporting">
            {admin ? 'Admin' : 'Member'}
          </Text>
        </ScrollArea>
      }
      trigger={
        rail ? (
          <IconButton label={label} tooltip={me.name} icon={avatar} data-account-menu />
        ) : (
          <Button
            variant="ghost"
            aria-label={label}
            icon={avatar}
            className={cn('min-w-0 flex-1 justify-start px-1', sheet && 'min-h-11')}
            data-account-menu
          >
            {me.name}
          </Button>
        )
      }
    >
      <MenuItem ref={firstItem} icon={<UserRound />} onClick={() => openSettings('account')}>
        Account settings
      </MenuItem>
      {admin && (
        <MenuItem icon={<UsersRound />} onClick={() => openSettings('members')}>
          Members
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuItem icon={<LogOut />} onClick={() => void signOut()}>
        Sign out
      </MenuItem>
    </Menu>
  );
}
