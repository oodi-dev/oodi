import { Ellipsis, Search } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useKept } from '../../hooks/useKept';
import { useLadderState } from '../../hooks/useLadderState';
import { epicTasks, epicProgress, progressText, sortEpics } from '../../lib/epics';
import { ladderOf } from '../../lib/ladder';
import { openPlace } from '../../lib/openPlace';
import { MORE_PATH, epicPlace, overviewState, paneState, shownPane, taskPlace } from '../../lib/phonePlaces';
import { FINISHED_BATCH, TASK_GROUP_LABELS, groupTasks, taskStatus } from '../../lib/tasks';
import { epicPath, taskPath } from '../../lib/views';
import type { TaskView as Task } from '../../generated/protocol';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ListRow } from '../../ui/ListRow';
import { ScreenBar } from '../../ui/Screen';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { PhonePage, PhoneSection } from './PhonePage';

/** How many finished tasks show at first. */
const FINISHED_SHOWN = 3;

/** Where a phone starts: epics, tasks by what they need, and sessions without a task. */
export function PhoneOverview({ send }: { send: (message: ClientMessage) => void }) {
  const state = useLadderState();
  const navigate = useNavigate();
  const loaded = useStore((s) => s.tasksLoaded && s.epicsLoaded);
  const [finished, setFinished] = useKept('finished', FINISHED_SHOWN);
  const ladder = ladderOf(state);
  const epics = sortEpics(state.epics).filter((epic) => epic.state !== 'closed');
  const groups = groupTasks(state.tasks);
  const windows = state.allSessions.flatMap((session) =>
    ladder.plainWindows(session.id).flatMap((step) => {
      const window = session.windows.find((item) => item.id === step.place.id);
      return window ? [{ session, window, step }] : [];
    }),
  );
  const row = (task: Task) => {
    const place = taskPlace(task, state);
    return (
      <ListRow
        key={task.id}
        align="start"
        media={<StateDot shape={place.state!.shape} label={place.state!.label} />}
        title={<span className="wrap-anywhere">{task.title}</span>}
        description={
          <span className="wrap-anywhere">
            <Text variant="inherit" mono>
              {place.id}
            </Text>
            {` · ${taskStatus(task)}`}
            {task.epic != null && ` · E${task.epic}`}
          </span>
        }
        onClick={() => navigate(taskPath(task.id))}
      />
    );
  };
  return (
    <PhonePage
      place={{ title: 'Overview', state: overviewState(state) }}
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
      {epics.length > 0 && (
        <PhoneSection title="Epics" count={epics.length}>
          {epics.map((epic) => {
            const { state: status } = epicPlace(epic.id, state);
            return (
              <ListRow
                key={epic.id}
                align="start"
                media={<StateDot shape={status!.shape} label={status!.label} />}
                title={<span className="wrap-anywhere">{epic.title}</span>}
                description={
                  <span className="wrap-anywhere">
                    <Text variant="inherit" mono>{`E${epic.id}`}</Text>
                    {` · ${progressText(epicProgress(epicTasks(epic.id, state.tasks)))}`}
                  </span>
                }
                onClick={() => navigate(epicPath(epic.id))}
              />
            );
          })}
        </PhoneSection>
      )}
      {groups.map(([group, tasks]) => {
        const hidden = group === 'finished' ? Math.max(0, tasks.length - finished) : 0;
        return (
          <div key={group} className="flex flex-col gap-1">
            <PhoneSection title={TASK_GROUP_LABELS[group]} count={tasks.length}>
              {(hidden ? tasks.slice(0, finished) : tasks).map(row)}
            </PhoneSection>
            {hidden > 0 && (
              <Button
                variant="ghost"
                className="min-h-11 w-full"
                onClick={() => setFinished(finished + FINISHED_BATCH)}
              >
                {`Show ${Math.min(hidden, FINISHED_BATCH)} more`}
              </Button>
            )}
          </div>
        );
      })}
      {loaded && !groups.length && !epics.length && (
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
                title={<span className="wrap-anywhere">{`Session ${session.name}, window ${window.name}`}</span>}
                description={label}
                onClick={() => openPlace(ladder, step, send, navigate)}
              />
            );
          })}
        </PhoneSection>
      )}
    </PhonePage>
  );
}
