import { Ellipsis, Search } from 'lucide-react';
import { Fragment, memo, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { TaskView as Task } from '../../generated/protocol';
import { useKept } from '../../hooks/useKept';
import { useLadderState } from '../../hooks/useLadderState';
import { formatSince } from '../../lib/agentGroups';
import { ladderOf } from '../../lib/ladder';
import { openPlace } from '../../lib/openPlace';
import { canStart, finishedAt, phoneOverview, progressLine, sinceLabel } from '../../lib/phoneOverview';
import { MORE_PATH, paneState, shownPane, windowTitle } from '../../lib/phonePlaces';
import { FINISHED_BATCH, taskRef, taskState, taskStatus } from '../../lib/tasks';
import { epicPath, taskPath } from '../../lib/views';
import type { ClientMessage, ControlRequest } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { EpicProgress } from '../../ui/EpicProgress';
import { ListRow } from '../../ui/ListRow';
import { ScreenBar } from '../../ui/Screen';
import { StateDot, type StateShape } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { PhonePage, PhoneSection } from './PhonePage';
import { useOverviewTime, useRecordLook, useStill, type Visit } from './useOverview';

function Start({ id, request }: { id: number; request: ControlRequest }) {
  const [busy, setBusy] = useState(false);
  const start = async () => {
    const { tasks, epics, taskProfiles } = useStore.getState();
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const task = byId.get(id);
    if (!task || !canStart(task, byId, new Map(epics.map((epic) => [epic.id, epic])), taskProfiles)) return;
    setBusy(true);
    await request({ type: 'task_action', id, action: { type: 'start' } });
    setBusy(false);
  };
  return (
    <Button className="min-h-11 min-w-11" aria-label={`Start ${taskRef(id)}`} loading={busy} onClick={start}>
      Start
    </Button>
  );
}

interface RowProps {
  id: number;
  title: string;
  shape: StateShape;
  status: string;
  epic: number | null;
  age: string;
  news: boolean;
  start?: ControlRequest;
}

// A session update or a new tasks snapshot rarely changes more than one row.
const TaskRow = memo(function TaskRow({ id, title, shape, status, epic, age, news, start }: RowProps) {
  const navigate = useNavigate();
  return (
    <ListRow
      data-news={news ? id : undefined}
      align="start"
      media={<StateDot shape={shape} />}
      title={<span className="wrap-anywhere">{title}</span>}
      description={
        <span className="wrap-anywhere">
          <Text variant="inherit" mono>
            {taskRef(id)}
          </Text>
          {!start && ` · ${status}`}
          {epic != null && (
            <>
              {' '}
              · <Text variant="inherit" mono>{`E${epic}`}</Text>
            </>
          )}
        </span>
      }
      meta={
        age && (
          <Text variant="supporting" tabular>
            {age}
          </Text>
        )
      }
      actions={start && <Start id={id} request={start} />}
      onClick={() => navigate(taskPath(id))}
    />
  );
});

interface Props {
  visit: Visit;
  send: (message: ClientMessage) => void;
  request: ControlRequest;
}

export function PhoneOverview({ visit, send, request }: Props) {
  const navigate = useNavigate();
  const [limit, setLimit] = useKept('finished', 3);
  const { state, profiles, memberNames, now, look, loaded } = useStill({
    loaded: useStore((s) => s.tasksLoaded && s.epicsLoaded),
    state: useLadderState(),
    memberNames: useStore((s) => s.memberNames),
    profiles: useStore((s) => s.taskProfiles),
    look: visit,
    now: useOverviewTime(),
  });
  const { tasks, allSessions, epics, workspaces } = state;
  const [offered, setOffered] = useState<Set<number>>(() => new Set());
  const overview = useMemo(
    () => phoneOverview(tasks, allSessions, epics, profiles, look, { workspaces, memberNames, offered }),
    [tasks, allSessions, epics, profiles, look, workspaces, memberNames, offered],
  );
  const { needs, agents, running, news, drafts, loose, past, progress, byEpic } = overview;
  // Keep the remaining Start buttons through the first launch, until leaving this page.
  useEffect(() => {
    if (!loaded || running.length) return;
    if (drafts.length !== offered.size || drafts.some((task) => !offered.has(task.id)))
      setOffered(new Set(drafts.map((task) => task.id)));
  }, [loaded, running, drafts, offered]);
  const root = useRef<HTMLDivElement>(null);
  useRecordLook(root, overview.finished, loaded, look);
  const ladder = ladderOf(state);
  const asking = new Set(needs.agents.map(({ window }) => window.id));
  const windows = allSessions.flatMap((session) =>
    ladder.plainWindows(session.id).flatMap((step) => {
      const window = session.windows.find((item) => item.id === step.place.id);
      return window && !asking.has(window.id) ? [{ session, window, step }] : [];
    }),
  );
  const since = sinceLabel(look.at, now);
  const title = needs.count
    ? `${needs.count} ${needs.count === 1 ? 'thing needs' : 'things need'} you`
    : 'Nothing needs you';
  const active = running.length
    ? `${running.length} ${running.length === 1 ? 'task' : 'tasks'} running`
    : 'Nothing is running';
  const summary = `${active}, ${news.length || 'nothing'} finished since ${since}`;
  const row = (task: Task, kind?: 'news' | 'start') => {
    const { shape } = taskState(task);
    const asks = needs.requesting.has(task);
    const news = kind === 'news';
    const age = news
      ? finishedAt(task)
      : (task.attention?.since ?? finishedAt(task) ?? task.steps[task.steps.length - 1]?.started_at ?? task.created_at);
    const status = news ? (task.accepted ? 'Accepted' : 'Merged') : asks ? 'Waiting for an answer' : taskStatus(task);
    return (
      <TaskRow
        key={task.id}
        id={task.id}
        title={task.title}
        shape={news ? 'done' : asks ? 'attention' : shape}
        status={status}
        epic={task.epic}
        age={age == null ? '' : formatSince(age, now)}
        news={news}
        start={kind === 'start' ? request : undefined}
      />
    );
  };
  const hidden = past.length - limit;
  return (
    <PhonePage
      place={
        loaded
          ? { title, headingLabel: `Overview. ${title}`, children: <Text color="secondary">{summary}</Text> }
          : { title: 'Loading overview…' }
      }
      bar={
        <ScreenBar>
          <Button
            size="lg"
            icon={<Search />}
            className="min-h-11 flex-1"
            onClick={() => useStore.getState().setGoToOpen(true)}
          >
            Find
          </Button>
          <Button
            size="lg"
            variant="ghost"
            icon={<Ellipsis />}
            className="min-h-11"
            onClick={() => navigate(MORE_PATH)}
          >
            More
          </Button>
        </ScreenBar>
      }
    >
      {loaded && (
        <div ref={root} className="flex flex-col gap-5">
          {progress.size > 0 && (
            <PhoneSection title="Epics">
              {[...progress].map(([id, counts]) => (
                <ListRow
                  key={id}
                  title={<span className="wrap-anywhere">{byEpic.get(id)!.title}</span>}
                  description={
                    <span className="flex flex-col gap-1.5 pt-0.5">
                      <EpicProgress {...counts} />
                      <span className="wrap-anywhere">
                        <Text variant="inherit" mono>{`E${id}`}</Text>
                        {progressLine(counts, since)
                          .split(' · ')
                          .map((part) => (
                            <Fragment key={part}>
                              {' '}
                              · <span className="inline-block">{part}</span>
                            </Fragment>
                          ))}
                      </span>
                    </span>
                  }
                  onClick={() => navigate(epicPath(id))}
                />
              ))}
            </PhoneSection>
          )}
          {needs.count > 0 && (
            <PhoneSection title="Needs you" count={needs.count}>
              {needs.tasks.map((task) => row(task))}
              {agents.map(({ pane, session, window, index, owner, context, question }) => (
                <ListRow
                  key={pane.id}
                  align="start"
                  media={<StateDot shape="attention" />}
                  title={<span className="wrap-anywhere">{windowTitle(session, window, index)}</span>}
                  description={
                    <span className="wrap-anywhere">{[owner, context, question].filter(Boolean).join(' · ')}</span>
                  }
                  onClick={() => useStore.getState().navigateToPane(pane.id)}
                />
              ))}
            </PhoneSection>
          )}
          {running.length > 0 && (
            <PhoneSection title="Running" count={running.length}>
              {running.map((task) => row(task))}
            </PhoneSection>
          )}
          {news.length > 0 && (
            <PhoneSection title={`Finished since ${since}`}>{news.map((task) => row(task, 'news'))}</PhoneSection>
          )}
          {drafts.length > 0 && (
            <PhoneSection title="Can start" count={drafts.length}>
              {drafts.map((task) => row(task, 'start'))}
            </PhoneSection>
          )}
          {loose.length + past.length > 0 && (
            <div className="flex flex-col gap-1">
              <PhoneSection title="Tasks without an epic" count={loose.length + past.length}>
                {loose.map((task) => row(task))}
                {past.slice(0, limit).map((task) => row(task))}
              </PhoneSection>
              {hidden > 0 && (
                <Button variant="ghost" className="min-h-11 w-full" onClick={() => setLimit(limit + FINISHED_BATCH)}>
                  {`Show ${Math.min(hidden, FINISHED_BATCH)} more`}
                </Button>
              )}
            </div>
          )}
          {!tasks.length && !progress.size && !needs.count && (
            <EmptyState compact title="No tasks yet" description="Start one under More, or on a computer." />
          )}
          {windows.length > 0 && (
            <PhoneSection title="Not part of a task" count={windows.length}>
              {windows.map(({ session, window, step }) => {
                const { shape, label } = paneState(shownPane(window), state.agentPanes);
                return (
                  <ListRow
                    key={window.id}
                    align="start"
                    media={<StateDot shape={shape} />}
                    title={<span className="wrap-anywhere">{windowTitle(session, window)}</span>}
                    description={label}
                    onClick={() => openPlace(ladder, step, send, navigate)}
                  />
                );
              })}
            </PhoneSection>
          )}
        </div>
      )}
    </PhonePage>
  );
}
