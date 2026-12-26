import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Doc, EpicView, TaskView as Task } from '../../generated/protocol';
import { useChat } from '../../hooks/useChat';
import { useKept } from '../../hooks/useKept';
import { useLadderState } from '../../hooks/useLadderState';
import { useLevel } from '../../hooks/useLevel';
import { formatSince } from '../../lib/agentGroups';
import { lastWords } from '../../lib/chat/lastWords';
import { PLANNER_STATE_LABELS, epicTasks } from '../../lib/epics';
import { nextNeed } from '../../lib/phoneNext';
import { canStart, finishedAt, phoneDelivered } from '../../lib/phoneOverview';
import { phoneNeeds } from '../../lib/phoneNeeds';
import { agentState, epicPlace, subpage, subpagePath } from '../../lib/phonePlaces';
import { FINISHED_BATCH, endedUnmerged, taskGroup, waitingSummary } from '../../lib/tasks';
import { epicPath } from '../../lib/views';
import type { ControlRequest } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { EpicProgress } from '../../ui/EpicProgress';
import { ListRow } from '../../ui/ListRow';
import { LoadingText } from '../../ui/LoadingText';
import { ProblemCard } from '../../ui/ProblemCard';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { AgentMarkdown, type ResolveLink } from '../AgentMarkdown';
import { useEpicActions } from '../tasks/epicActions';
import { PlannerDialog, plannerStartLabels } from '../tasks/PlannerDialog';
import { useNow } from '../tasks/TasksView';
import { AgentAsk } from './AgentAsk';
import { NextButton } from './NextButton';
import { usePhoneBar } from './PhoneBar';
import { PhonePage, PhoneSection } from './PhonePage';
import { Gone } from './PhoneTask';
import { TaskRow } from './TaskRow';
import { startable } from './startable';
import { useStill } from './useOverview';
import { MoreActions, useLeave, usePageActions } from './usePageActions';

interface Props {
  id: number;
  request: ControlRequest;
}

/** An epic on a phone, or its docs. */
export function PhoneEpic({ id, request }: Props) {
  const { pathname, search } = useLocation();
  const epic = useStore((s) => s.epics.find((item) => item.id === id));
  const loaded = useStore((s) => s.tasksLoaded && s.epicsLoaded);
  if (!epic || !loaded) return <Gone id={`E${id}`} title={loaded ? 'No such epic' : 'Loading…'} />;
  const sub = subpage(pathname, search);
  if (sub?.name === 'docs') return <DocsPage epic={epic} />;
  if (sub?.name === 'doc') return <DocPage epic={epic} path={sub.value} />;
  return <EpicPage epic={epic} request={request} />;
}

/** By what a task needs, each list in the overview's order. */
function sort(tasks: Task[], canStartNow: (task: Task) => boolean, asking: Set<Task>) {
  const lists = { running: [] as Task[], ready: [] as Task[], waiting: [] as Task[], finished: [] as Task[] };
  for (const task of tasks) {
    const group = taskGroup(task);
    if (asking.has(task)) continue;
    if (phoneDelivered(task) || group === 'finished' || group === 'cleanup') lists.finished.push(task);
    else if (canStartNow(task)) lists.ready.push(task);
    else if (group === 'draft' || group === 'blocked') lists.waiting.push(task);
    else lists.running.push(task);
  }
  const ended = (task: Task) => finishedAt(task) ?? Infinity;
  lists.running.sort((a, b) => b.id - a.id);
  lists.finished.sort((a, b) => ended(b) - ended(a) || b.id - a.id);
  return lists;
}

function EpicPage({ epic, request }: { epic: EpicView; request: ControlRequest }) {
  const navigate = useNavigate();
  const now = useNow(30_000);
  const live = { state: useLadderState(), profiles: useStore((s) => s.taskProfiles) };
  // Only what shows keeps still under a finger. What acts, and asks first, goes by the tasks as they are.
  const { state, profiles } = useStill(live);
  const mine = epicTasks(epic.id, state.tasks);
  const actions = useEpicActions(epic, live.state.tasks, request);
  const { planner, closed, drafts } = actions;
  const { pane } = planner;
  const running = planner.state === 'running' && pane;
  const chat = useChat(running && pane.chat ? pane.id : null);
  const agent = running && agentState(pane.agent_status.state);
  const asks = running && pane.agent_status.state === 'blocked';
  const words = chat.view && lastWords(chat.view);
  const [settled, settle] = useKept<string | null>('settled', null);
  useLevel('planner', actions.closePlannerDialog, actions.plannerDialogOpen);
  const [starting, setStarting] = useState<ReadonlySet<number>>(new Set());

  const byId = new Map(state.tasks.map((task) => [task.id, task]));
  const byEpic = new Map(state.epics.map((item) => [item.id, item]));
  const { tasks: needs, requesting } = phoneNeeds(mine, state.allSessions);
  const lists = sort(mine, (task) => canStart(task, byId, byEpic, profiles), new Set(needs));

  const start = async (id: number) => {
    if (!startable(id)) return;
    setStarting((was) => new Set(was).add(id));
    await request({ type: 'task_action', id, action: { type: 'start' } });
    setStarting((was) => new Set([...was].filter((item) => item !== id)));
  };
  const leave = useLeave('/');
  const { label: startLabel } = plannerStartLabels(planner);
  const page = usePageActions({
    start_planner: {
      label: startLabel,
      applies: actions.plannerStartable,
      run: actions.openPlannerDialog,
      busy: actions.isBusy('start_planner'),
    },
    start_all: {
      label: 'Start all drafts',
      applies: actions.canStartAll,
      confirm: () => ({
        title: `Start ${drafts.length === 1 ? 'the draft' : `all ${drafts.length} drafts`} of E${epic.id}?`,
        description: 'Each starts its agents now, or once the tasks it waits for are finished.',
        actionLabel: 'Start all',
        actionVariant: 'primary',
        subject: JSON.stringify(drafts.map((task) => task.id)),
      }),
      run: () => void actions.act({ type: 'start_all' }, "Can't start the tasks"),
    },
    cancel_all: {
      label: 'Cancel all tasks',
      applies: actions.canCancelAll,
      confirm: actions.confirmCancelAll,
      run: () => void actions.act({ type: 'cancel_all' }, "Can't cancel the tasks"),
      destructive: true,
    },
    close: {
      label: 'Close epic',
      applies: actions.canClose,
      confirm: actions.confirmClose,
      run: (cancel) => void actions.act({ type: 'close', cancel_tasks: cancel }, "Can't close the epic"),
      destructive: true,
    },
    reopen: {
      label: 'Reopen epic',
      applies: actions.canReopen,
      run: () => void actions.act({ type: 'reopen' }, "Can't reopen the epic"),
    },
    delete: {
      label: 'Delete epic',
      applies: true,
      reason: actions.deleteReason,
      busy: actions.deleting,
      confirm: actions.confirmDelete,
      run: async () => {
        if (await actions.act({ type: 'delete' }, "Can't delete the epic")) leave();
      },
      destructive: true,
    },
  });

  const next = settled !== null && !asks ? nextNeed(state, epicPath(epic.id)) : null;
  const button = next ? (
    <NextButton next={next} />
  ) : asks ? null : running ? (
    <Button size="lg" className="min-h-11" onClick={() => useStore.getState().navigateToPane(pane.id)}>
      Message planner
    </Button>
  ) : (
    actions.plannerStartable && (
      <Button
        size="lg"
        className="min-h-11"
        loading={page.actions.start_planner.busy}
        onClick={() => page.press('start_planner')}
      >
        {startLabel}
      </Button>
    )
  );
  // As the overview counts.
  const total = mine.filter((task) => !endedUnmerged(task)).length;
  const finished = mine.filter(phoneDelivered).length;
  // One that was delivered and still needs the user, as for its cleanup, fills the bar once.
  const undecided = needs.filter((task) => !phoneDelivered(task) && !endedUnmerged(task)).length;
  const remaining = total - finished - lists.running.length - undecided;
  const afterMerge = needs.filter(phoneDelivered).length;
  const cleanup = afterMerge === needs.length ? ' after merging' : ` (${afterMerge} after merging)`;
  const counts = [
    total ? `${finished} of ${total} ${total === 1 ? 'task' : 'tasks'} finished` : 'No tasks',
    lists.running.length > 0 && `${lists.running.length} running`,
    needs.length > 0 && `${needs.length} ${needs.length === 1 ? 'needs' : 'need'} you${afterMerge ? cleanup : ''}`,
    remaining > 0 && `${remaining} remaining`,
    asks && 'planner needs you',
  ].filter(Boolean);
  const place = epicPlace(epic.id, state);
  const list = (title: string, tasks: Task[], shown: number, row: (task: Task) => ReactNode) =>
    tasks.length > 0 && <FoldedList title={title} tasks={tasks} shown={shown} row={row} />;
  const failure = planner.ws?.phase === 'error' ? planner.ws.error : planner.ws?.agent?.error;

  return (
    <PhonePage
      place={{
        ...place,
        state: needs.length || asks ? { shape: 'attention', label: 'Needs you' } : place.state,
        children: (
          <span className="flex flex-col gap-1.5 pt-1" data-phone-progress>
            <EpicProgress total={total} finished={finished} running={lists.running.length} needs={undecided} />
            <Text variant="supporting">{counts.join(' · ')}</Text>
          </span>
        ),
      }}
      bar={usePhoneBar(button)}
    >
      {page.dialog}
      {actions.plannerDialogOpen && <PlannerDialog epic={epic} actions={actions} />}
      {asks && <AgentAsk pane={pane} chat={chat} role="Planner" onAnswered={() => settle('Answered.')} />}
      {settled !== null && !asks && (
        <Text role="status" color="secondary" className="px-1" data-phone-outcome>
          <StateDot shape="info" className="me-1.5 align-middle" />
          {`${settled}${next ? '' : ' Nothing else needs you.'}`}
        </Text>
      )}
      {!asks && agent && (
        <PhoneSection title="Planner">
          <ListRow
            align="start"
            media={<StateDot shape={agent.shape} />}
            title={
              <span className="line-clamp-6 wrap-anywhere">
                {words ?? (pane.chat && !chat.loaded ? 'Loading…' : 'No words yet')}
              </span>
            }
            description={agent.label}
            actionLabel={pane.chat ? 'Open the planner’s chat' : 'Open the planner’s terminal'}
            data-phone-planner
            onClick={() => useStore.getState().navigateToPane(pane.id)}
          />
        </PhoneSection>
      )}
      {planner.state === 'failed' || planner.state === 'stopped' ? (
        <ProblemCard title={PLANNER_STATE_LABELS[planner.state]} failed={planner.state === 'failed'} choices={[]}>
          {failure}
        </ProblemCard>
      ) : (
        planner.state === 'setup' && <Text color="secondary">{PLANNER_STATE_LABELS.setup}</Text>
      )}
      {list('Needs you', needs, 10, (task) => (
        <TaskRow key={task.id} task={task} now={now} asks={requesting.has(task)} />
      ))}
      {list('Running', lists.running, 10, (task) => (
        <TaskRow key={task.id} task={task} now={now} />
      ))}
      {list('Can start', lists.ready, 5, (task) => (
        <TaskRow
          key={task.id}
          task={task}
          now={now}
          status="Can start"
          start={{ busy: starting.has(task.id), run: () => void start(task.id) }}
        />
      ))}
      {list('Waiting for others', lists.waiting, 5, (task) => (
        <TaskRow key={task.id} task={task} now={now} status={waitingSummary(task, state.tasks) ?? undefined} />
      ))}
      {list('Finished', lists.finished, 3, (task) => (
        <TaskRow key={task.id} task={task} now={now} />
      ))}
      {!mine.length && (
        <EmptyState
          compact
          title="No tasks yet"
          description={
            closed ? 'Reopen the epic to add tasks to it.' : 'The planner creates them, or you do under More.'
          }
        />
      )}
      <PhoneSection title="Details">
        <ListRow
          align="start"
          title="Docs"
          description={epic.docs.length === 1 ? '1 doc' : `${epic.docs.length} docs`}
          meta={<ChevronRight aria-hidden className="size-4" />}
          data-phone-docs
          onClick={() => navigate(subpagePath(epicPath(epic.id), 'docs'))}
        />
        <ListRow align="start" title="Created" description={`${formatSince(epic.created_at, now)} ago`} />
      </PhoneSection>
      <MoreActions page={page} except={[running ? null : 'start_planner']} />
    </PhonePage>
  );
}

/** A list whose rest shows on request, also after Back. */
function FoldedList({
  title,
  tasks,
  shown,
  row,
}: {
  title: string;
  tasks: Task[];
  shown: number;
  row: (task: Task) => ReactNode;
}) {
  const [limit, setLimit] = useKept(title, shown);
  const hidden = tasks.length - limit;
  return (
    <div className="flex flex-col gap-1">
      <PhoneSection title={title} count={tasks.length}>
        {tasks.slice(0, limit).map(row)}
      </PhoneSection>
      {hidden > 0 && (
        <Button
          variant="ghost"
          className="min-h-11 w-full"
          aria-label={`Show ${Math.min(hidden, FINISHED_BATCH)} more: ${title}`}
          onClick={() => setLimit(limit + FINISHED_BATCH)}
        >
          {`Show ${Math.min(hidden, FINISHED_BATCH)} more`}
        </Button>
      )}
    </div>
  );
}

function DocsPage({ epic }: { epic: EpicView }) {
  const navigate = useNavigate();
  const rows = (docs: Doc[]) =>
    docs.map((doc) => (
      <ListRow
        key={doc.path}
        align="start"
        title={
          <Text mono className="wrap-anywhere">
            {doc.path}
          </Text>
        }
        description={<span className="line-clamp-2 wrap-anywhere">{doc.first_line.replace(/^#+\s*/, '')}</span>}
        meta={<ChevronRight aria-hidden className="size-4" />}
        onClick={() => navigate(subpagePath(epicPath(epic.id), 'doc', doc.path))}
      />
    ));
  const included = epic.docs.filter((doc) => doc.included);
  const others = epic.docs.filter((doc) => !doc.included);
  return (
    <PhonePage place={{ id: `E${epic.id}`, context: epic.title, title: 'Docs' }} bar={usePhoneBar()}>
      {included.length > 0 && (
        <PhoneSection title="In every prompt" count={included.length}>
          {rows(included)}
        </PhoneSection>
      )}
      {others.length > 0 && (
        <PhoneSection title="By reference" count={others.length}>
          {rows(others)}
        </PhoneSection>
      )}
      {!epic.docs.length && <EmptyState compact title="No docs yet" />}
    </PhonePage>
  );
}

const fileUrl = (path: string) => `/api/file?path=${encodeURIComponent(path)}`;

function DocPage({ epic, path }: { epic: EpicView; path: string }) {
  // Only what the epic lists, as the address is anyone's.
  const listed = epic.docs.some((doc) => doc.path === path);
  const file = listed && epic.dir ? `${epic.dir}/${path}` : null;
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { head } = epic;
  useEffect(() => {
    if (!file) return;
    const abort = new AbortController();
    fetch(fileUrl(file), { cache: 'no-store', signal: abort.signal })
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(response.statusText))))
      .then(
        (next) => {
          setText(next);
          setError(null);
        },
        (reason) => !abort.signal.aborted && setError(reason instanceof Error ? reason.message : String(reason)),
      );
    return () => abort.abort();
  }, [file, head]);
  const { id, dir, docs } = epic;
  const resolve = useCallback<ResolveLink>(
    (href) => {
      if (/^([a-z][a-z\d+.-]*:|\/|#)/i.test(href) || !dir) return null;
      const { pathname } = new URL(href, `http://docs/${path}`);
      let target = pathname.slice(1);
      try {
        target = decodeURIComponent(target);
      } catch {
        // A stray percent sign.
      }
      return docs.some((doc) => doc.path === target)
        ? { to: subpagePath(epicPath(id), 'doc', target) }
        : { href: fileUrl(`${dir}/${target}`) };
    },
    [id, dir, docs, path],
  );
  return (
    <PhonePage place={{ id: `E${epic.id}`, context: epic.title, title: path }} bar={usePhoneBar()}>
      {!file ? (
        <EmptyState compact title="No such doc" />
      ) : text !== null ? (
        <div data-phone-doc>
          <AgentMarkdown text={text} resolve={resolve} />
        </div>
      ) : error ? (
        <EmptyState compact title="Can't open the doc" description={error} />
      ) : (
        <LoadingText>Loading…</LoadingText>
      )}
    </PhonePage>
  );
}
