import { ChevronRight } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { TaskView as Task } from '../../generated/protocol';
import { useKept } from '../../hooks/useKept';
import { formatSince } from '../../lib/agentGroups';
import { lastWords } from '../../lib/chat/lastWords';
import { FORGES, changeRef } from '../../lib/forges';
import { subpage, subpagePath, taskPlace, type PlaceText } from '../../lib/phonePlaces';
import { plain } from '../../lib/plain';
import {
  ACCEPT_OPTIONS,
  MERGE_OPTIONS,
  agentLabel,
  checksSummary,
  dependencyLinks,
  dependencyStatus,
  formatDuration,
  mergeSummary,
  paneRole,
  reportStep,
  rowTiming,
  stepAgent,
  stepLabel,
  taskOutcome,
  taskRef,
  taskRows,
  taskStatus,
  waitsForChecks,
  type TaskRow as StepRow,
  type RowProgress,
} from '../../lib/tasks';
import { epicPath, taskPath } from '../../lib/views';
import type { ControlRequest } from '../../protocol/messages';
import { findPaneState, useStore } from '../../state/store';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Collapsible } from '../../ui/Collapsible';
import { EmptyState } from '../../ui/EmptyState';
import { ListRow } from '../../ui/ListRow';
import { MenuRadioGroup, MenuRadioItem, MenuSeparator } from '../../ui/Menu';
import { ProblemCard } from '../../ui/ProblemCard';
import { StateDot, type StateShape } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { AgentMarkdown } from '../AgentMarkdown';
import { BranchChanges } from '../files/GitCommitDiffPreview';
import { attentionDescription, attentionTitle, isFinished } from '../tasks/taskActions';
import { useNow } from '../tasks/TasksView';
import { AgentAsk } from './AgentAsk';
import { usePhoneBar } from './PhoneBar';
import { PhonePage, PhoneSection } from './PhonePage';
import { stepReport, taskFixes, taskSince } from './taskPage';
import { MoreActions } from './usePageActions';
import { useLastLine } from './useLastLine';
import { useTaskPage } from './useTaskPage';

interface Props {
  id: number;
  request: ControlRequest;
}

/** A task on a phone, or what its page opens: a report or its changes. */
export function PhoneTask({ id, request }: Props) {
  const { pathname, search } = useLocation();
  const task = useStore((s) => s.tasks.find((item) => item.id === id));
  const loaded = useStore((s) => s.tasksLoaded);
  if (!task) return <Gone id={taskRef(id)} title={loaded ? 'No such task' : 'Loading…'} />;
  const sub = subpage(pathname, search);
  if (sub?.name === 'report') return <ReportPage task={task} request={request} step={sub.value} />;
  if (sub?.name === 'changes') return <ChangesPage task={task} request={request} />;
  return <TaskPage task={task} request={request} />;
}

/** A place that isn't there, or not yet. */
export function Gone({ id, title }: { id: string; title: string }) {
  return (
    <PhonePage place={{ id, title }} bar={usePhoneBar()}>
      {null}
    </PhonePage>
  );
}

const PROGRESS: Record<RowProgress, StateShape> = { done: 'done', active: 'working', planned: 'pending' };
const PROBLEMS = ['error', 'agent_error', 'checks_failed', 'conflicts', 'agent_exited', 'pane_closed', 'missing'];
/** How many of a long task's steps show at first: the last ones. */
const STEPS_SHOWN = 5;

function usePlace(task: Task, view: ReturnType<typeof useTaskPage>) {
  const now = useNow(30_000);
  const since = taskSince(task, view.pending.length ? view.pending[0].agent_since : null);
  const place = taskPlace(task, view.state);
  return {
    now,
    place: {
      ...place,
      state: place.state && {
        ...place.state,
        label: (isFinished(task) && taskOutcome(task)) || place.state.label,
        detail: since === null ? undefined : formatSince(since, now),
      },
    },
  };
}

function TaskPage({ task, request }: { task: Task; request: ControlRequest }) {
  const navigate = useNavigate();
  const view = useTaskPage(task, request);
  const { state, can, step, pending, problem, chat, stuck, stuckChat, prompt, page, workspace } = view;
  const { place, now } = usePlace(task, view);
  const here = taskPath(task.id);
  const role = (paneId: string) => paneRole(task, workspace, paneId).role;
  const fixes = problem ? taskFixes(task, can, step) : [];
  const shownFixes = fixes.flatMap((fix) => (fix === 'pull_request' ? [] : [fix]));
  const report = stepReport(task);
  const draft = task.phase === 'draft';
  const links = draft || task.phase === 'blocked' ? dependencyLinks(task, state.tasks) : [];
  // An agent that stopped may have asked something in its last words.
  const stopped = task.attention?.reason === 'question' || task.attention?.reason === 'agent_error';
  const words = chat.view && lastWords(chat.view);
  const stuckWords = stuckChat.view && lastWords(stuckChat.view);
  const stop = `${stuck?.id}-${task.attention?.since}`;
  const told = prompt.about === stop ? prompt.state : null;
  const reachable = stuckChat.connected && !!stuckChat.view?.live;
  // What it does, if its place doesn't say so already, such as waiting for a usage limit.
  const doing = isFinished(task) || draft || pending.length || problem ? null : taskStatus(task);
  const why = task.attention && attentionDescription(task.attention);

  return (
    <PhonePage place={place} bar={view.bar}>
      {view.dialogs}
      {pending.length > 0 && (
        <AgentAsk
          pane={pending[0]}
          chat={chat}
          role={role(pending[0].id)}
          others={pending.length - 1}
          onAnswered={() => view.settle('Answered.')}
        />
      )}
      {problem && (
        <ProblemCard
          // What was typed was for this stop, and goes once it arrived.
          key={`${stop}-${told === 'arrived'}`}
          title={task.attention ? attentionTitle(task) : taskStatus(task)}
          disabled={told !== null && prompt.settling}
          failed={!!task.attention && PROBLEMS.includes(task.attention.reason)}
          choices={fixes.map((fix, i) => {
            const variant = i ? 'secondary' : 'primary';
            if (fix === 'pull_request')
              return {
                label: `Open ${changeName(task)}`,
                variant,
                onClick: () => window.open(task.pr!.url, '_blank', 'noopener'),
              };
            const { label, busy } = page.actions[fix];
            return { label, variant, loading: busy, onClick: () => page.press(fix) };
          })}
          onWords={stopped && stuck && stuckChat.view ? (text) => prompt.send(stuck.id, text, stop) : undefined}
          wordsDisabled={!reachable || told === 'sending' || told === 'arrived'}
          wordsNote={
            told === 'failed'
              ? reachable
                ? 'It didn’t reach the agent. Send it again.'
                : 'It didn’t reach the agent. You can send it again once it is connected.'
              : told === 'sending'
                ? 'Sending…'
                : null
          }
        >
          {why ?? (stopped ? stuckWords : null)}
        </ProblemCard>
      )}
      {view.outcome && (
        <Text role="status" color="secondary" className="px-1" data-phone-outcome>
          {view.outcome}
        </Text>
      )}
      {doing && doing !== place.state?.label && (
        <Text color="secondary" className="px-1 wrap-anywhere" data-phone-status>
          {doing}
        </Text>
      )}
      {task.phase === 'canceled' && task.cancel_reason && (
        <Text className="px-1 wrap-anywhere" data-phone-cancel-reason>
          {task.cancel_reason}
        </Text>
      )}
      {report ? (
        <PhoneSection title={reportStep(task) ? 'Report' : 'Last report'}>
          <ReportRow task={task} index={report.index} now={now} onClick={() => navigate(subpagePath(here, 'report'))} />
        </PhoneSection>
      ) : (
        (draft || task.phase === 'blocked') &&
        task.body && (
          <Card className="p-3" data-phone-description>
            <AgentMarkdown text={task.body} />
          </Card>
        )
      )}
      {links.length > 0 && (
        <PhoneSection title="Waits for" count={links.length}>
          {links.map((link) => {
            const { label, shape } = dependencyStatus(link);
            const { id } = link.task ?? { id: link.dependency.task };
            return (
              <ListRow
                key={id}
                align="start"
                media={<StateDot shape={shape} />}
                title={<span className="wrap-anywhere">{link.task?.title ?? 'A deleted task'}</span>}
                description={`${taskRef(id)} · ${label}`}
                onClick={link.task ? () => navigate(taskPath(id)) : undefined}
              />
            );
          })}
        </PhoneSection>
      )}
      <Agents task={task} view={view} words={words} />
      {!draft && <Steps task={task} now={now} />}
      <Details task={task} view={view} described={!!report || (!draft && task.phase !== 'blocked')} />
      <MoreActions page={page} except={[view.own === 'message' ? null : view.own, ...shownFixes]}>
        <Deciding task={task} view={view} />
      </MoreActions>
    </PhonePage>
  );
}

const changeName = (task: Task) =>
  task.pr ? `${FORGES[task.pr.forge].change} ${changeRef(task.pr.forge, task.pr.number)}` : '';

/** A step's report, by its first lines. */
function ReportRow({ task, index, now, onClick }: { task: Task; index: number; now: number; onClick: () => void }) {
  const step = task.steps[index];
  return (
    <ListRow
      align="start"
      title={<span className="line-clamp-6 wrap-anywhere">{plain(step.report!.summary)}</span>}
      description={
        <span className="wrap-anywhere">
          {[
            stepLabel(step, task.outcome.type === 'report'),
            step.ended_at !== null && `${formatSince(step.ended_at, now)} ago`,
            step.report!.findings && 'with findings',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      }
      meta={<ChevronRight aria-hidden className="size-4" />}
      actionLabel="Read the report"
      data-phone-report
      onClick={onClick}
    />
  );
}

/** The task's agents and its shell, by what they said last. */
function Agents({ task, view, words }: { task: Task; view: ReturnType<typeof useTaskPage>; words: string | null }) {
  const { state, agent, workspace, chat } = view;
  const over = task.phase === 'done' || task.phase === 'canceled';
  const shell = over ? undefined : findPaneState(state, workspace?.shell_pane);
  const line = useLastLine(shell?.id ?? null);
  const ids = over
    ? []
    : [agent?.id, ...task.steps.map((step) => step.pane_id).reverse(), task.implementer_pane, task.planner_pane];
  const agents = [...new Set(ids)].flatMap((id) => {
    const pane = id !== shell?.id ? findPaneState(state, id) : undefined;
    return pane ? [pane] : [];
  });
  if (!agents.length && !shell) return null;
  const open = (paneId: string) => useStore.getState().navigateToPane(paneId);
  return (
    <PhoneSection title="Now">
      {agents.map((pane) => {
        const { role } = paneRole(task, workspace, pane.id);
        const { state: status } = pane.agent_status;
        const shape = status === 'blocked' ? 'attention' : status === 'working' ? 'working' : 'done';
        const said = pane.id === agent?.id && pane.chat ? (chat.loaded ? words : null) : null;
        return (
          <ListRow
            key={pane.id}
            align="start"
            media={<StateDot shape={shape} />}
            title={
              <span className="wrap-anywhere">{`${pane.chat ? 'Chat' : 'Terminal'} with the ${role.toLowerCase()}`}</span>
            }
            description={
              <span className="line-clamp-3 wrap-anywhere">
                {said ?? (status === 'blocked' ? 'Waiting for an answer' : status === 'working' ? 'Working' : 'Idle')}
              </span>
            }
            data-phone-agent={pane.id}
            onClick={() => open(pane.id)}
          />
        );
      })}
      {shell && (
        <ListRow
          align="start"
          media={<StateDot shape="done" />}
          title="Terminal"
          description={
            <Text variant="inherit" mono={line !== null} className="line-clamp-2 wrap-anywhere">
              {line ?? 'A shell in the worktree'}
            </Text>
          }
          data-phone-shell={shell.id}
          onClick={() => open(shell.id)}
        />
      )}
    </PhoneSection>
  );
}

function stepView(task: Task, row: StepRow, progress: RowProgress): { label: string; text: string; shape: StateShape } {
  const shape = progress === 'active' && task.attention ? 'attention' : PROGRESS[progress];
  switch (row.type) {
    case 'step': {
      const agent = stepAgent(task, row.step);
      const used = 'models' in row.step ? row.step.models : undefined;
      return {
        label: stepLabel(row.step, task.outcome.type === 'report'),
        text: agent ? agentLabel(agent, used, 'launched' in row.step && row.step.launched) : '',
        shape,
      };
    }
    case 'checks':
      return {
        label: 'Checks',
        text: progress === 'planned' ? 'On the pull request' : checksSummary(row.round, waitsForChecks(task)),
        shape: row.round?.state === 'failed' ? 'error' : shape,
      };
    case 'merge':
      return { label: 'Merge', text: mergeSummary(task), shape };
  }
}

function Steps({ task, now }: { task: Task; now: number }) {
  const navigate = useNavigate();
  const [all, setAll] = useKept('steps', false);
  const rows = taskRows(task);
  // The rest are planned or older.
  const taken = rows.filter(({ progress }) => progress !== 'planned').length;
  const first = all ? 0 : Math.max(0, taken - STEPS_SHOWN + 1);
  const hidden = first > 1 ? first : 0;
  return (
    <div className="flex flex-col gap-1">
      <PhoneSection title="Steps" count={rows.length}>
        {rows.slice(hidden).map(({ row, progress }, i) => {
          const { label, text, shape } = stepView(task, row, progress);
          const timing = rowTiming(task, row);
          const index = row.type === 'step' && 'agent' in row.step ? task.steps.indexOf(row.step) : -1;
          const report = task.steps[index]?.report;
          return (
            <ListRow
              key={hidden + i}
              align="start"
              media={<StateDot shape={shape} />}
              title={<span className="wrap-anywhere">{label}</span>}
              description={
                <span className="wrap-anywhere">
                  {[progress === 'planned' && 'Planned', text, report && 'reported'].filter(Boolean).join(' · ')}
                </span>
              }
              meta={
                <>
                  {timing && (
                    <Text variant="supporting" tabular>
                      {formatDuration('startedAt' in timing ? now - timing.startedAt : timing.seconds)}
                    </Text>
                  )}
                  {report && <ChevronRight aria-hidden className="size-4" />}
                </>
              }
              data-phone-step={row.type === 'step' ? row.step.kind : row.type}
              onClick={report ? () => navigate(subpagePath(taskPath(task.id), 'report', String(index))) : undefined}
            />
          );
        })}
      </PhoneSection>
      {hidden > 0 && (
        <Button variant="ghost" className="min-h-11 w-full" onClick={() => setAll(true)}>
          {`Show ${hidden} earlier steps`}
        </Button>
      )}
    </div>
  );
}

function Details({ task, view, described }: { task: Task; view: ReturnType<typeof useTaskPage>; described: boolean }) {
  const navigate = useNavigate();
  const { state, step, workspace } = view;
  const epic = state.epics.find((item) => item.id === task.epic);
  const { pr } = task;
  const window = state.allSessions
    .flatMap((session) => session.windows.map((win) => ({ session, win })))
    .find(({ win }) => win.id === workspace?.window_id);
  const base = workspace?.base ?? task.requested_base;
  const repo = workspace?.repo_root ?? task.repo;
  const next = <ChevronRight aria-hidden className="size-4" />;
  const fact = (name: string, value: string | null | undefined, more = '') =>
    value && (
      <ListRow
        align="start"
        title={<span className="wrap-anywhere">{name}</span>}
        description={
          <Text variant="inherit" mono className="wrap-anywhere">
            {value + more}
          </Text>
        }
      />
    );
  return (
    <PhoneSection title="Details">
      {step.changes && (
        <ListRow
          align="start"
          title="Changes"
          description="What the branch changes, to read"
          meta={next}
          data-phone-changes
          onClick={() => navigate(subpagePath(taskPath(task.id), 'changes'))}
        />
      )}
      {pr && (
        <ListRow
          align="start"
          title={<span className="wrap-anywhere">{capital(changeName(task))}</span>}
          description={
            <span className="wrap-anywhere">
              {[
                capital(pr.status),
                pr.checks && `checks ${CHECKS[pr.checks]}`,
                pr.conflicts && 'conflicts with its base',
                `opens ${FORGES[pr.forge].name}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          }
          meta={next}
          onClick={() => globalThis.open(pr.url, '_blank', 'noopener')}
        />
      )}
      {epic && (
        <ListRow
          align="start"
          title={<span className="wrap-anywhere">{epic.title}</span>}
          description={`Epic E${epic.id}`}
          meta={next}
          onClick={() => navigate(epicPath(epic.id))}
        />
      )}
      {described && task.body && (
        <li className="px-2">
          <Collapsible label="What it was asked">
            <div className="pb-2" data-phone-description>
              <AgentMarkdown text={task.body} />
            </div>
          </Collapsible>
        </li>
      )}
      {fact('Window', window && `${window.session.name} › ${window.win.name}`)}
      {fact('Branch', workspace?.branch, base ? ` from ${base}` : '')}
      {!workspace?.branch && fact('Base branch', base)}
      {fact('Repository', repo)}
    </PhoneSection>
  );
}
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
const CHECKS = { pending: 'running', success: 'passed', failure: 'failed' };

/** Who merges or accepts, while that can change. */
function Deciding({ task, view: { decidable, act, page } }: { task: Task; view: ReturnType<typeof useTaskPage> }) {
  const { outcome } = task;
  if (!decidable) return null;
  return (
    <>
      {outcome.type === 'pull_request' ? (
        <MenuRadioGroup
          label="Who merges"
          value={outcome.merge}
          onChange={(merge) => {
            if (merge === outcome.merge) return;
            if (merge === 'manual') void act({ type: 'set_merge', merge });
            else page.press(merge);
          }}
        >
          {MERGE_OPTIONS.map(({ value, label }) => (
            <MenuRadioItem key={value} value={value}>
              {label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      ) : (
        <MenuRadioGroup
          label="Who accepts"
          value={outcome.accept}
          onChange={(accept) => {
            if (accept === outcome.accept) return;
            if (accept === 'manual') void act({ type: 'set_accept', accept });
            else page.press('auto_accept');
          }}
        >
          {ACCEPT_OPTIONS.map(({ value, label }) => (
            <MenuRadioItem key={value} value={value}>
              {label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      )}
      <MenuSeparator />
    </>
  );
}

/** A step's report in full. The one that accepting delivers, else the newest, has the task's own action. */
function ReportPage({ task, request, step }: { task: Task; request: ControlRequest; step: string }) {
  const view = useTaskPage(task, request);
  const back = usePhoneBar();
  const now = useNow(60_000);
  const shown = stepReport(task, step === '' ? undefined : Number(step));
  const last = shown?.index === stepReport(task)?.index;
  const at = shown && task.steps[shown.index];
  const place: PlaceText = {
    id: taskRef(task.id),
    context: task.title,
    title: at ? `Report: ${stepLabel(at, task.outcome.type === 'report')}` : 'Report',
  };
  const decides = view.own === 'merge' || view.own === 'accept' || view.outcome !== null;
  return (
    <PhonePage
      place={{
        ...place,
        children: at?.ended_at != null && (
          <Text variant="supporting">
            {`${agentLabel(at.agent, at.models, at.launched)} · ${formatSince(at.ended_at, now)} ago`}
          </Text>
        ),
      }}
      bar={last && decides ? view.bar : back}
    >
      {view.dialogs}
      {view.outcome && (
        <Text role="status" color="secondary" data-phone-outcome>
          {view.outcome}
        </Text>
      )}
      {shown ? (
        <>
          <div data-phone-report-text>
            <AgentMarkdown text={shown.report.summary} />
          </div>
          {shown.report.findings && (
            <section aria-label="Findings" className="flex flex-col gap-1.5">
              <Text weight="semibold">Findings</Text>
              <AgentMarkdown text={shown.report.findings} />
            </section>
          )}
        </>
      ) : (
        <EmptyState compact title="No report yet" />
      )}
    </PhonePage>
  );
}

const ignore = () => {};

function ChangesPage({ task, request }: { task: Task; request: ControlRequest }) {
  const view = useTaskPage(task, request);
  const back = usePhoneBar();
  const { changes } = view.step;
  return (
    <PhonePage
      flush={!!changes}
      place={{ id: taskRef(task.id), context: task.title, title: 'Changes' }}
      bar={view.own === 'merge' || view.outcome !== null ? view.bar : back}
    >
      {view.dialogs}
      {view.outcome && <Banner status="info" title={view.outcome} />}
      {changes?.worktree ? (
        <BranchChanges cwd={changes.worktree} context={3} onMissingDefault={ignore} />
      ) : (
        <EmptyState compact title="No changes to show" description="The task's worktree is gone." />
      )}
    </PhonePage>
  );
}
