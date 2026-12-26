import { ChartNoAxesCombined, ChevronRight, Info, MessagesSquare, Plus, Settings2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTeamMe } from '../../hooks/useTeamMe';
import { cliLabel } from '../../lib/agents';
import { chatAgents, openNewChat } from '../../lib/chat/agents';
import { lastSession, pagePath } from '../../lib/views';
import { useStore } from '../../state/store';
import { ListRow, RowTrigger } from '../../ui/ListRow';
import { Menu, MenuItem } from '../../ui/Menu';
import { Text } from '../../ui/Text';
import { AccountMenu } from '../AccountMenu';
import { AGENTS } from '../AgentIcon';
import { usePhoneBar } from './PhoneBar';
import { PhonePage, PhoneSection } from './PhonePage';

const next = <ChevronRight aria-hidden className="size-4" />;

/** What isn't work under way: starting some, how much is left, and oodi itself. */
export function PhoneMore() {
  const navigate = useNavigate();
  const me = useTeamMe();
  const update = useStore((s) => s.updateStatus);
  const { setNewRequested, setSettingsOpen, setOverlay } = useStore.getState();
  const row = (title: string, icon: ReactNode, onClick: () => void, description?: string) => (
    <ListRow media={icon} title={title} description={description} meta={next} onClick={onClick} />
  );
  return (
    <PhonePage place={{ title: 'More' }} bar={usePhoneBar()}>
      <PhoneSection title="Start">
        {row('New task', <Plus aria-hidden className="size-4" />, () => setNewRequested({ kind: 'task' }))}
        <NewChat />
      </PhoneSection>
      <PhoneSection title="oodi">
        {row('Usage and limits', <ChartNoAxesCombined aria-hidden className="size-4" />, () =>
          navigate(pagePath('usage')),
        )}
        {row('Settings', <Settings2 aria-hidden className="size-4" />, () => setSettingsOpen(true))}
        {row(
          'About oodi',
          <Info aria-hidden className="size-4" />,
          () => setOverlay({ mode: 'info', title: 'About oodi' }),
          update?.state === 'available' ? `${update.latest} is available` : undefined,
        )}
        {me?.id && (
          <li className="flex">
            <AccountMenu me={me} closeSurfaces={() => {}} />
          </li>
        )}
      </PhoneSection>
      <Text variant="supporting" as="p" className="px-1" data-phone-computer>
        On a computer: editors, files, Git, the browser, split panes, live terminals side by side, the timeline,
        processes, and key bindings.
      </Text>
    </PhonePage>
  );
}

/** In a window of the session used last. */
function NewChat() {
  const config = useStore((s) => s.config);
  const health = useStore((s) => s.sandboxHealth);
  const session = useStore((s) => lastSession(s.allSessions));
  const agents = chatAgents(config, session, health) ?? [];
  if (!session || !agents.length) return null;
  return (
    <li>
      <Menu sheet label="New chat" trigger={<RowTrigger icon={<MessagesSquare />}>New chat</RowTrigger>}>
        {agents.map((agent) => {
          const Logo = AGENTS.get(agent)?.logo;
          return (
            <MenuItem
              key={agent}
              icon={Logo && <Logo aria-hidden />}
              onClick={() => void openNewChat(session.id, agent)}
            >
              {cliLabel(agent)}
            </MenuItem>
          );
        })}
      </Menu>
    </li>
  );
}
