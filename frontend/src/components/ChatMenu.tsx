import { Menu, MenuGroup, MenuItem } from '../ui/Menu';
import { IconButton } from '../ui/Button';
import { MessagesSquare } from 'lucide-react';
import type { AgentCli } from '../generated/protocol';
import { chatAgents } from '../lib/chat/agents';
import { cliLabel } from '../lib/agents';
import { chatOver, useStore } from '../state/store';
import type { SessionState } from '../state/types';
import { AGENTS } from './AgentIcon';

interface ChatMenuProps {
  /** The active pane has a chat. */
  hasChat: boolean;
  /** This tab shows it. */
  shown: boolean;
  /** Installed agents, the default first. */
  agents: AgentCli[];
  onToggle: () => void;
  onNew: (agent: AgentCli) => void;
}

export function useChatMenuState(session: SessionState | undefined) {
  const config = useStore((state) => state.config);
  const sandboxHealth = useStore((state) => state.sandboxHealth);
  const window = session?.windows[session.active_window];
  const pane = window?.zoomed_pane
    ? window.panes.find((item) => item.id === window.zoomed_pane)
    : window?.panes[window.active_pane];
  const shown = useStore((state) => chatOver(state, pane?.id));
  return { hasChat: !!pane?.chat, shown, agents: chatAgents(config, session, sandboxHealth) ?? [] };
}

/** The status bar or phone dock's chat button. */
export function ChatMenu({
  size = 'sm',
  hasChat,
  shown,
  agents,
  onToggle,
  onNew,
}: ChatMenuProps & { size?: 'sm' | 'lg' }) {
  return (
    <Menu
      label="Chat"
      side="top"
      align="end"
      trigger={
        <IconButton
          label="Chat"
          size={size}
          icon={<MessagesSquare className={size === 'lg' ? 'size-5' : undefined} />}
          aria-pressed={hasChat ? shown : undefined}
        />
      }
    >
      {hasChat && (
        <MenuItem icon={<MessagesSquare />} onClick={onToggle}>
          {shown ? 'Hide chat' : 'Show chat'}
        </MenuItem>
      )}
      {agents.length > 0 && (
        <MenuGroup label="New chat">
          {agents.map((agent) => {
            const Logo = AGENTS.get(agent)?.logo;
            return (
              <MenuItem
                key={agent}
                icon={Logo && <Logo aria-hidden className={size === 'lg' ? 'size-6' : undefined} />}
                onClick={() => onNew(agent)}
              >
                {cliLabel(agent)}
              </MenuItem>
            );
          })}
        </MenuGroup>
      )}
    </Menu>
  );
}
