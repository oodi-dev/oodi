import { useLocation } from 'react-router-dom';
import { FIND_PATH, MORE_PATH, TERMINALS_PATH, workKind } from '../../lib/phonePlaces';
import type { PageRoute } from '../../lib/views';
import type { ClientMessage, ControlRequest } from '../../protocol/messages';
import { PhoneEpic } from './PhoneEpic';
import { PhoneFind } from './PhoneFind';
import { PhoneAgents } from './PhoneAgents';
import { PhoneMore } from './PhoneMore';
import { PhoneOverview } from './PhoneOverview';
import { PhoneTask } from './PhoneTask';
import { PhoneTerminals } from './PhoneTerminals';
import { PhoneUsage } from './PhoneUsage';
import { PhoneWork } from './PhoneWork';
import { PhoneWorkspace } from './PhoneWorkspace';
import type { Visit } from './useOverview';

interface Props {
  route: PageRoute | null;
  visit: Visit | null;
  send: (message: ClientMessage) => void;
  request: ControlRequest;
}

/** What an address shows on a phone, over the windows, which have none here. */
export function PhonePlace({ route, visit, send, request }: Props) {
  const { pathname } = useLocation();
  if (pathname === '/') return visit && <PhoneOverview visit={visit} send={send} request={request} />;
  if (pathname === TERMINALS_PATH) return <PhoneTerminals send={send} request={request} />;
  if (pathname === FIND_PATH) return <PhoneFind send={send} />;
  if (pathname === MORE_PATH) return <PhoneMore />;
  const kind = workKind(pathname);
  if (kind) return <PhoneWork kind={kind} request={request} />;
  if (!route) return null;
  if (route.taskId !== null) return <PhoneTask id={route.taskId} request={request} />;
  if (route.epicId != null) return <PhoneEpic id={route.epicId} request={request} />;
  if (route.workspaceId != null) return <PhoneWorkspace id={route.workspaceId} />;
  return route.page === 'usage' ? <PhoneUsage /> : <PhoneAgents send={send} request={request} />;
}
