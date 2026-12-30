import type { ReactNode } from 'react';
import type { Workspace } from '../../generated/protocol';
import { useKept } from '../../hooks/useKept';
import { useLadderState } from '../../hooks/useLadderState';
import { sortEpics } from '../../lib/epics';
import { LIST_PAGE_TITLES, type ListPage } from '../../lib/ladder';
import { workProgress } from '../../lib/phoneOverview';
import { phoneTaskLists, repositories } from '../../lib/phoneWork';
import { FINISHED_BATCH, waitingSummary } from '../../lib/tasks';
import { pagePath } from '../../lib/views';
import type { ControlRequest } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { List } from '../../ui/ListRow';
import { LoadingText } from '../../ui/LoadingText';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Selector } from '../../ui/Selector';
import { Text } from '../../ui/Text';
import { PhoneTabs, useSwitchRoot } from './PhoneBar';
import { NewSheet } from './PhoneNew';
import { PhonePage, PhoneSection } from './PhonePage';
import { ProgressRow, WorkspaceRow } from './PlaceRows';
import { TaskRow } from './TaskRow';
import { useOverviewTime, useStill } from './useOverview';

const first = { epics: 'epic', tasks: 'task', workspaces: 'workspace' } as const;
const kinds = (Object.keys(LIST_PAGE_TITLES) as ListPage[]).map((value) => ({ value, label: LIST_PAGE_TITLES[value] }));

interface Props {
  kind: ListPage;
  request: ControlRequest;
}

export function PhoneWork({ kind, request }: Props) {
  const { switchRoot, focusKind } = useSwitchRoot();
  return (
    <PhonePage
      initialFocus={focusKind ? '[role="radio"][aria-checked="true"]' : undefined}
      place={{ title: 'Work', actions: <NewSheet first={first[kind]} /> }}
      bar={<PhoneTabs current="Work" />}
    >
      <div className="flex flex-col gap-3 sideways:pe-1">
        <SegmentedControl
          label="Kind"
          hideLabel
          fill
          value={kind}
          options={kinds}
          onChange={(next) => switchRoot(pagePath(next), { focusKind: true })}
        />
        <Results kind={kind} request={request} />
      </div>
    </PhonePage>
  );
}

function Results({ kind, request }: Props) {
  const { state, profiles, now, loaded } = useStill({
    state: useLadderState(),
    profiles: useStore((s) => s.taskProfiles),
    now: useOverviewTime(),
    loaded: useStore((s) =>
      kind === 'workspaces' ? s.workspacesLoaded || s.workspaces.length > 0 : s.tasksLoaded && s.epicsLoaded,
    ),
  });
  const [selected, setSelected] = useKept('repository', '');
  const [past, setPast] = useKept('past', false);
  const [limit, setLimit] = useKept('limit', FINISHED_BATCH);
  if (!loaded) return <LoadingText>{`Loading ${kind}…`}</LoadingText>;
  const items = state[kind];
  if (!items.length)
    return (
      <EmptyState
        compact
        title={`No ${kind} yet`}
        description={`Use + to create ${kind === 'epics' ? 'an' : 'a'} ${first[kind]}.`}
      />
    );
  const { choices, repo, matches } = repositories(items, state.workspaces, selected);

  function batched<T>(label: string, items: T[], row: (item: T) => ReactNode) {
    const more = Math.min(FINISHED_BATCH, items.length - limit);
    return (
      <>
        <Rows label={label}>{items.slice(0, limit).map(row)}</Rows>
        {more > 0 && (
          <Button variant="ghost" className="min-h-11 w-full" onClick={() => setLimit(limit + FINISHED_BATCH)}>
            {`Show ${more} more`}
          </Button>
        )}
      </>
    );
  }

  function show(total: number, finished: number, rows: (done: boolean) => ReactNode) {
    const open = total - finished;
    const done = !open || (past && finished > 0);
    const current = `Open ${open}`;
    const ended = `${kind === 'epics' ? 'Closed' : 'Finished'} ${finished}`;
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-1">
          {open && finished ? (
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="min-h-11"
                aria-pressed={!done}
                onClick={() => setPast(false)}
              >
                {current}
              </Button>
              <Button variant="ghost" size="sm" className="min-h-11" aria-pressed={done} onClick={() => setPast(true)}>
                {ended}
              </Button>
            </div>
          ) : (
            <Text variant="supporting" className="px-1">
              {done ? ended : current}
            </Text>
          )}
          {choices.length > 1 && (
            <Selector
              label="Repository"
              hideLabel
              className="max-w-full basis-40 grow"
              value={repo}
              options={[
                { value: '', label: 'All repositories' },
                ...choices.map((choice) => ({
                  ...choice,
                  content: <span className="wrap-anywhere">{choice.label}</span>,
                })),
              ]}
              onChange={(value) => {
                if (value === repo) return;
                setSelected(value);
                setLimit(FINISHED_BATCH);
              }}
            />
          )}
        </div>
        {rows(done)}
      </>
    );
  }

  if (kind === 'epics') {
    const epics = sortEpics(state.epics.filter(matches));
    const closed = epics.filter((epic) => epic.state === 'closed');
    return show(epics.length, closed.length, (done) => {
      const visible = done ? closed : epics.filter((epic) => epic.state === 'open');
      const progress = workProgress(visible, state.tasks, state.allSessions, state.workspaces);
      return (
        <Rows label={done ? 'Closed epics' : 'Open epics'}>
          {visible.map((epic) => (
            <ProgressRow key={epic.id} epic={epic} counts={progress.get(epic.id)!} />
          ))}
        </Rows>
      );
    });
  }
  if (kind === 'workspaces') {
    const workspaces = state.workspaces.filter(matches).sort((a, b) => b.id - a.id);
    const cleaned = workspaces.filter((item) => item.phase === 'cleaned_up');
    const row = (workspace: Workspace) => <WorkspaceRow key={workspace.id} workspace={workspace} state={state} />;
    return show(workspaces.length, cleaned.length, (done) =>
      done ? (
        batched('Finished workspaces', cleaned, row)
      ) : (
        <Rows label="Open workspaces">{workspaces.filter((item) => item.phase !== 'cleaned_up').map(row)}</Rows>
      ),
    );
  }

  const tasks = state.tasks.filter(matches);
  const { needs, requesting, running, ready, waiting, finished } = phoneTaskLists(tasks, state, profiles);
  return show(tasks.length, finished.length, (done) =>
    done ? (
      batched('Finished tasks', finished, (task) => <TaskRow key={task.id} task={task} now={now} inEpic />)
    ) : (
      <>
        {needs.length > 0 && (
          <PhoneSection title="Needs you" count={needs.length}>
            {needs.map((task) => (
              <TaskRow key={task.id} task={task} now={now} asks={requesting.has(task)} inEpic />
            ))}
          </PhoneSection>
        )}
        {running.length > 0 && (
          <PhoneSection title="Running" count={running.length}>
            {running.map((task) => (
              <TaskRow key={task.id} task={task} now={now} inEpic />
            ))}
          </PhoneSection>
        )}
        {ready.length + waiting.length > 0 && (
          <PhoneSection title="Not started" count={ready.length + waiting.length}>
            {ready.map((task) => (
              <TaskRow key={task.id} task={task} now={now} inEpic start={request} />
            ))}
            {waiting.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                now={now}
                inEpic
                status={waitingSummary(task, state.tasks) ?? undefined}
              />
            ))}
          </PhoneSection>
        )}
      </>
    ),
  );
}

function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Card className="p-1">
      <List aria-label={label}>{children}</List>
    </Card>
  );
}
