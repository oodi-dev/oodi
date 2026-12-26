import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import type { CleanupReason, Workspace, WorkspaceAction } from '../../generated/protocol';
import { useLadderState } from '../../hooks/useLadderState';
import { formatSince } from '../../lib/agentGroups';
import { paneState, workspacePane, workspacePlace } from '../../lib/phonePlaces';
import { epicPath, taskPath } from '../../lib/views';
import {
  describeReason,
  ownerEpic,
  ownerTask,
  workspaceAbilities,
  workspaceAction,
  workspaceRef,
  workspaceStatus,
} from '../../lib/workspaces';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { Collapsible } from '../../ui/Collapsible';
import { ListRow } from '../../ui/ListRow';
import { ProblemCard } from '../../ui/ProblemCard';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { useNow } from '../tasks/TasksView';
import { usePhoneBar } from './PhoneBar';
import { Fact, PhonePage, PhoneSection } from './PhonePage';
import { Gone } from './PhoneTask';
import { MoreActions, useLeave, usePageActions } from './usePageActions';

/** A workspace that is no task's: a task's page is about both. */
export function PhoneWorkspace({ id }: { id: number }) {
  const workspace = useStore((s) => s.workspaces.find((item) => item.id === id));
  const loaded = useStore((s) => s.workspacesLoaded);
  if (!workspace) return <Gone id={`W${id}`} title={loaded ? 'No such workspace' : 'Loading…'} />;
  const task = ownerTask(workspace);
  if (task !== null) return <Navigate to={taskPath(task)} replace />;
  return <WorkspacePage workspace={workspace} />;
}

function WorkspacePage({ workspace }: { workspace: Workspace }) {
  const { id, phase, agent, git } = workspace;
  const navigate = useNavigate();
  const state = useLadderState();
  const now = useNow(60_000);
  const epic = state.epics.find((item) => item.id === ownerEpic(workspace));
  const can = workspaceAbilities(workspace, epic?.state);
  const [busy, setBusy] = useState<WorkspaceAction['type'] | null>(null);
  const [refused, setRefused] = useState<{ reasons: CleanupReason[]; keepBranch: boolean } | null>(null);
  const leave = useLeave('/');
  // Its Git state may have changed since the last check.
  const active = phase === 'active';
  useEffect(() => {
    if (active) void workspaceAction(id, { type: 'refresh' });
  }, [id, active]);

  const acting = useRef(false);
  const act = async (action: WorkspaceAction) => {
    if (acting.current) return false;
    acting.current = true;
    setBusy(action.type);
    const result = await workspaceAction(id, action);
    acting.current = false;
    setBusy(null);
    if (result.ok) {
      setRefused(null);
      return true;
    }
    if (result.reasons.length && action.type === 'clean_up')
      setRefused({ reasons: result.reasons, keepBranch: !!action.keep_branch });
    else useStore.getState().showToast(result.error, 'error');
    return false;
  };
  const lost = refused?.reasons.map(describeReason) ?? [];
  const page = usePageActions({
    retry: { label: 'Retry', applies: can.retry, busy: busy === 'retry', run: () => void act({ type: 'retry' }) },
    clean_up: {
      label: 'Clean up',
      applies: can.cleanUp,
      busy: busy === 'clean_up',
      destructive: true,
      confirm: () => ({
        title: `Clean up W${id}?`,
        description:
          'Removes its worktree and window. oodi refuses while it has uncommitted changes, commits no other branch has, or programs running.',
        actionLabel: 'Clean up',
        subject: `W${id}`,
        option: can.keepBranch
          ? { label: 'Keep the branch', tip: 'oodi created it for the workspace, and deletes it otherwise.' }
          : undefined,
      }),
      run: (keep) => void act({ type: 'clean_up', force: false, keep_branch: keep }),
    },
    force: {
      label: 'Clean up anyway',
      applies: can.cleanUp && !!refused,
      unlisted: true,
      busy: busy === 'clean_up',
      confirm: () => ({
        title: `Clean up W${id} anyway?`,
        description: `Removes it with what it holds: ${lost.join('; ')}.`,
        actionLabel: 'Clean up anyway',
        subject: `W${id}`,
      }),
      run: () => void act({ type: 'clean_up', force: true, keep_branch: !!refused?.keepBranch }),
    },
    delete: {
      label: 'Delete',
      applies: can.delete,
      busy: busy === 'delete',
      destructive: true,
      confirm: () => ({
        title: `Delete W${id}?`,
        description: 'Removes the cleaned-up workspace from oodi.',
        actionLabel: 'Delete',
        subject: `W${id}`,
      }),
      run: async () => {
        if (await act({ type: 'delete' })) leave();
      },
    },
  });

  const window =
    phase === 'cleaned_up'
      ? undefined
      : state.allSessions
          .flatMap((session) => session.windows.map((win) => ({ session, win })))
          .find(({ win }) => win.id === workspace.window_id);
  const main = window && workspacePane(workspace, state.allSessions);
  const open = (paneId: string) => useStore.getState().navigateToPane(paneId);
  // Its window may have been closed.
  const [opening, setOpening] = useState(false);
  const shell = main?.id;
  useEffect(() => {
    if (!opening || !shell) return;
    setOpening(false);
    open(shell);
  }, [opening, shell]);
  // It may close again before it shows here.
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setOpening(false), 5000);
    return () => clearTimeout(timer);
  }, [opening]);
  const reopen = async () => {
    if (await act({ type: 'open' })) setOpening(true);
  };
  const button = main ? (
    <Button size="lg" className="min-h-11" onClick={() => open(main.id)}>
      {main.chat ? 'Open chat' : 'Open terminal'}
    </Button>
  ) : (
    can.open && (
      <Button size="lg" className="min-h-11" loading={busy === 'open' || opening} onClick={() => void reopen()}>
        Open terminal
      </Button>
    )
  );
  const error = phase === 'error' ? workspace.error : agent?.error;
  const others = window?.win.panes.filter((pane) => pane.id !== main?.id) ?? [];
  const ref = workspaceRef(workspace);
  return (
    <PhonePage place={workspacePlace(id, state)} bar={usePhoneBar(button)}>
      {page.dialog}
      {refused && can.cleanUp ? (
        <ProblemCard
          title="Cleaning up would lose or stop:"
          choices={[
            { label: 'Keep it', onClick: () => setRefused(null) },
            { label: 'Clean up anyway', loading: page.actions.force.busy, onClick: () => page.press('force') },
          ]}
        >
          {lost.join('\n')}
        </ProblemCard>
      ) : error ? (
        <ProblemCard
          failed
          title={workspaceStatus(workspace)}
          choices={
            can.retry ? [{ label: 'Retry', loading: page.actions.retry.busy, onClick: () => page.press('retry') }] : []
          }
        >
          {error}
        </ProblemCard>
      ) : (
        workspace.missing &&
        phase !== 'cleaned_up' && (
          <ProblemCard failed title="The worktree is gone" choices={[]}>
            Its directory was removed outside oodi. Clean up to forget it.
          </ProblemCard>
        )
      )}
      {others.length > 0 && (
        <PhoneSection title="Also in its window">
          {others.map((pane) => {
            const { shape, label } = paneState(pane, state.agentPanes);
            return (
              <ListRow
                key={pane.id}
                media={<StateDot shape={shape} />}
                title={pane.chat ? 'Chat' : 'Terminal'}
                description={label}
                meta={<ChevronRight aria-hidden className="size-4" />}
                onClick={() => open(pane.id)}
              />
            );
          })}
        </PhoneSection>
      )}
      <PhoneSection title="Details">
        {epic && (
          <ListRow
            align="start"
            title={<span className="wrap-anywhere">{epic.title}</span>}
            description={`Epic E${epic.id}, as its planner`}
            meta={<ChevronRight aria-hidden className="size-4" />}
            onClick={() => navigate(epicPath(epic.id))}
          />
        )}
        {agent?.prompt && (
          <li className="px-2">
            <Collapsible label="What it was asked">
              <Text as="div" className="pb-2 wrap-anywhere whitespace-pre-wrap">
                {agent.prompt}
              </Text>
            </Collapsible>
          </li>
        )}
        {git && phase !== 'cleaned_up' && (
          <Fact name="Git">{`${workspaceStatus(workspace)}${git.merged ? '' : ', not merged'}`}</Fact>
        )}
        {ref && (
          <Fact name={workspace.detached ? 'Checked out' : 'Branch'} mono>
            {ref + (workspace.base && !workspace.detached ? ` from ${workspace.base}` : '')}
          </Fact>
        )}
        {window && <Fact name="Window" mono>{`${window.session.name} › ${window.win.name}`}</Fact>}
        <Fact name="Repository" mono>
          {workspace.repo_root ?? workspace.repo}
        </Fact>
        <Fact name="Created">{`${formatSince(workspace.created_at, now)} ago`}</Fact>
      </PhoneSection>
      <MoreActions page={page} except={[error ? 'retry' : null]} />
    </PhonePage>
  );
}
