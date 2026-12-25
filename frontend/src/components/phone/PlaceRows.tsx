import { useNavigate } from 'react-router-dom';
import type { EpicView, SessionSnapshot, WindowSnapshot, Workspace } from '../../generated/protocol';
import { epicStatus, epicTasks, EPIC_SHAPE, EPIC_STATUS_LABELS } from '../../lib/epics';
import type { LadderState } from '../../lib/ladder';
import { paneState, shownPane, windowTitle, workspaceState } from '../../lib/phonePlaces';
import { epicPath, workspacePath } from '../../lib/views';
import { ListRow } from '../../ui/ListRow';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';

interface Props {
  state: LadderState;
}

function NumberedRow({
  id,
  title,
  state: { shape, label },
  path,
}: {
  id: string;
  title: string;
  state: ReturnType<typeof workspaceState>;
  path: string;
}) {
  const navigate = useNavigate();
  return (
    <ListRow
      align="start"
      media={<StateDot shape={shape} />}
      title={<span className="wrap-anywhere">{title}</span>}
      description={
        <span className="wrap-anywhere">
          <Text variant="inherit" mono>
            {id}
          </Text>
          {` · ${label}`}
        </span>
      }
      onClick={() => navigate(path)}
    />
  );
}

export function EpicRow({ epic, state }: Props & { epic: EpicView }) {
  const status = epicStatus(epic, epicTasks(epic.id, state.tasks));
  return (
    <NumberedRow
      id={`E${epic.id}`}
      title={epic.title}
      state={{ shape: EPIC_SHAPE[status], label: `Epic, ${EPIC_STATUS_LABELS[status].toLowerCase()}` }}
      path={epicPath(epic.id)}
    />
  );
}

export const WorkspaceRow = ({ workspace, state }: Props & { workspace: Workspace }) => (
  <NumberedRow
    id={`W${workspace.id}`}
    title={workspace.title}
    state={workspaceState(workspace, state)}
    path={workspacePath(workspace.id)}
  />
);

/** One with windows of tasks and workspaces only. Others are found by theirs. */
export const SessionRow = ({ session, onClick }: { session: SessionSnapshot; onClick: () => void }) => (
  <ListRow
    align="start"
    title={<span className="wrap-anywhere">{`Session ${session.name}`}</span>}
    description={session.windows.length === 1 ? '1 window' : `${session.windows.length} windows`}
    onClick={onClick}
  />
);

export function WindowRow({
  session,
  window,
  state,
  onClick,
}: Props & { session: SessionSnapshot; window: WindowSnapshot; onClick: () => void }) {
  const { shape, label } = paneState(shownPane(window), state.agentPanes);
  return (
    <ListRow
      align="start"
      media={<StateDot shape={shape} />}
      title={<span className="wrap-anywhere">{windowTitle(session, window)}</span>}
      description={label}
      onClick={onClick}
    />
  );
}
