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

/** Who is signed in (team mode), atop the side nav, with their account's menu. */
export function AccountMenu({ me, closeSurfaces }: { me: TeamMe; closeSurfaces: () => void }) {
  // The rail, not the saved setting: the mobile drawer is expanded either way.
  const { isCollapsed: rail } = useSideNavCollapse();
  const sheet = useMediaQuery(PHONE_QUERY);
  const openSettings = (tab: 'account' | 'members') => {
    closeSurfaces();
    useStore.getState().setSettingsOpen(true, tab);
  };
  return (
    <DropdownMenu
      presentation={sheet ? 'bottom-sheet' : 'popover'}
      menuWidth={220}
      header={
        <VStack className={`wrap-anywhere ${sheet ? '' : 'max-w-72 px-2 py-1'}`} data-account-details>
          {/* A sheet's title, the trigger's label, names them. */}
          {!sheet && <Text weight="semibold">{me.name}</Text>}
          {me.email && (
            <Text type="supporting" color="secondary">
              {me.email}
            </Text>
          )}
          <Text type="supporting" color="secondary">
            {me.role === 'admin' ? 'Admin' : 'Member'}
          </Text>
        </VStack>
      }
      renderTrigger={(props) => (
        <Button
          label={`Account: ${me.name}`}
          tooltip={rail ? me.name : undefined}
          variant="ghost"
          className={rail ? 'size-8 rounded-full p-0' : 'min-w-0 flex-1 justify-start px-1'}
          data-account-menu
          {...props}
        >
          {rail ? (
            <MemberAvatar name={me.name} />
          ) : (
            <HStack gap={2} vAlign="center" className="min-w-0">
              <MemberAvatar name={me.name} />
              <span className="truncate">{me.name}</span>
            </HStack>
          )}
        </Button>
      )}
      items={[
        {
          label: 'Account settings',
          icon: <Icon icon={UserRound} size="sm" />,
          onClick: () => openSettings('account'),
        },
        ...(me.role === 'admin'
          ? [
              {
                label: 'Members',
                icon: <Icon icon={UsersRound} size="sm" />,
                onClick: () => openSettings('members'),
              },
            ]
          : []),
        { type: 'divider' },
        { label: 'Sign out', icon: <Icon icon={LogOut} size="sm" />, onClick: () => void signOut() },
      ]}
    />
  );
}
