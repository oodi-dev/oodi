import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { cliLabel } from '../../lib/agents';
import { chatAgents, openNewChat } from '../../lib/chat/agents';
import type { NewRequest } from '../../lib/newItem';
import { openNewPane } from '../../lib/openNewPane';
import { MORE_PATH } from '../../lib/phonePlaces';
import { epicPath, lastSession, workspacePath } from '../../lib/views';
import type { ControlRequest } from '../../protocol/messages';
import { sessionsByLastUse } from '../../state/sessionMru';
import { useStore } from '../../state/store';
import { IconButton } from '../../ui/Button';
import { Menu, MenuGroup, MenuItem } from '../../ui/Menu';
import { Text } from '../../ui/Text';
import { NewDialog } from '../tasks/NewDialog';
import { useStill } from './useOverview';
import { useLeave } from './usePageActions';

/** New task, over any place of a phone. Kept as a phone turns, so its forms are too. */
export function PhoneNew({ phone, request }: { phone: boolean; request: ControlRequest }) {
  const navigate = useNavigate();
  const [creating, setCreating] = useState<NewRequest | null>(null);
  const [used, setUsed] = useState(false);
  const close = useCallback(() => setCreating(null), []);
  const requested = useStore((s) => s.newRequested);
  useEffect(() => {
    if (!phone || !requested) return;
    useStore.getState().setNewRequested(null);
    setCreating(requested);
    setUsed(true);
  }, [phone, requested]);
  // To the overview from More, which lists it.
  const { pathname } = useLocation();
  const leave = useLeave('/');
  if (!used) return null;
  return (
    <NewDialog
      opened={creating}
      onClose={close}
      request={request}
      onTaskCreated={pathname === MORE_PATH ? leave : close}
      onEpicCreated={(id) => navigate(epicPath(id))}
      onWorkspaceCreated={(id) => navigate(workspacePath(id))}
    />
  );
}

async function createTerminal(sessionId?: string): Promise<string | null> {
  try {
    const path = sessionId ? `/api/sessions/${sessionId}/windows` : '/api/sessions';
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!response.ok) throw new Error((await response.text()) || response.statusText);
    const { pane_id } = (await response.json()) as { pane_id: string };
    return pane_id;
  } catch (error) {
    useStore
      .getState()
      .showToast(
        `Couldn’t create the ${sessionId ? 'window' : 'session'}: ${error instanceof Error ? error.message : error}`,
        'error',
      );
    return null;
  }
}

/** Start something from a root, with its own kind first. */
export function NewSheet({ terminals = false }: { terminals?: boolean }) {
  const [busy, setBusy] = useState(false);
  const opening = async (request: Promise<void>) => {
    setBusy(true);
    try {
      await request;
    } finally {
      setBusy(false);
    }
  };
  return (
    <Menu
      sheet
      label="New"
      trigger={<IconButton label="New" tooltip={false} icon={<Plus />} loading={busy} className="min-h-11 min-w-11" />}
    >
      <NewItems terminals={terminals} opening={opening} />
    </Menu>
  );
}

function NewItems({ terminals, opening }: { terminals: boolean; opening: (request: Promise<void>) => void }) {
  const sessions = useStill(sessionsByLastUse(useStore((s) => s.allSessions)));
  const session = lastSession(sessions);
  const agents = chatAgents(
    useStore((s) => s.config),
    session,
    useStore((s) => s.sandboxHealth),
  );
  const { setNewRequested } = useStore.getState();
  const start = (sessionId?: string) => opening(openNewPane(createTerminal(sessionId)));
  const newSession = <MenuItem onClick={() => start()}>New session</MenuItem>;
  const windows = sessions.length > 0 && (
    <MenuGroup label="New window in">
      {sessions.map(({ id, name }) => (
        <MenuItem key={id} wraps onClick={() => start(id)}>
          <Text variant="inherit" mono>
            {name}
          </Text>
        </MenuItem>
      ))}
    </MenuGroup>
  );
  return (
    <>
      {terminals && newSession}
      <MenuItem onClick={() => setNewRequested({ kind: 'task' })}>New task</MenuItem>
      <MenuItem onClick={() => setNewRequested({ kind: 'workspace' })}>New workspace</MenuItem>
      {!terminals && newSession}
      {session && !!agents?.length && (
        <MenuGroup label="New chat">
          {agents.map((agent) => (
            <MenuItem key={agent} onClick={() => opening(openNewChat(session.id, agent))}>
              {cliLabel(agent)}
            </MenuItem>
          ))}
        </MenuGroup>
      )}
      {windows}
    </>
  );
}
