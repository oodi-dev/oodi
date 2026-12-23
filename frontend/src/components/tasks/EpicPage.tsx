import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { HStack, VStack, Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { shapeDot } from '../../lib/stateShapes';
import { List, ListItem } from '@astryxdesign/core/List';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { InfoTip } from '@astryxdesign/core/InfoTip';
import { Switch } from '@astryxdesign/core/Switch';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Link } from '@astryxdesign/core/Link';
import { Spinner } from '@astryxdesign/core/Spinner';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { FileText, ListTodo, Plus } from 'lucide-react';
import type { Doc, EpicView, TaskView as Task } from '../../generated/protocol';
import type { GitCommitDiffResult, GitLogCommit, GitLogResult } from '../../protocol/file-messages';
import type { ClientMessage } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { NARROW_QUERY } from '../../lib/touch';
import { dialogSize } from '../../lib/dialogSize';
import { layerTakesEscape } from '../../lib/layerEscape';
import { formatSince } from '../../lib/agentGroups';
import { parsePagePath, workspacePath } from '../../lib/views';
import { NativeEditor } from '../NativeEditor';
import { workspaceAgentLabel } from '../../lib/workspaces';
import { RouterLink } from '../RouterLink';
import { AgentStatusBadge } from '../PaneTitleBar';
import { SubmitHint, submitKey } from './newForm';
import { AgentFields, RepoField, useAgentModels } from './NewTaskDialog';
import {
  COMPACTION_PHASE_LABELS,
  EPIC_SHAPE,
  EPIC_STATUS_LABELS,
  PLANNER_STATE_LABELS,
  TOKENS_TIP,
  docName,
  docsPane,
  epicProgress,
  formatTokens,
  progressText,
  tokenLevel,
  type PlannerState,
} from '../../lib/epics';
import { CompactionCard, DiffFiles, fetchJson, useCompactionReview } from './EpicCompaction';
import { AgentSplit } from './AgentSplit';
import { useDefaultPlannerAgent, type EpicActions } from './epicActions';
import type { ConfirmSpec } from '../../lib/pageKeys';
import type { EpicsCtx } from './EpicsView';
import { TaskAgent } from './TaskAgent';
import { TaskGroups, useFoldedGroups } from './TaskGroups';
import { agentLabel, groupTasks, type TaskGroup } from '../../lib/tasks';

/** The page's sections, in key and Tab order; `compaction` shows while one is under way. */
export type EpicTab = 'tasks' | 'docs' | 'history' | 'compaction';

const EPIC_TABS: readonly EpicTab[] = ['tasks', 'docs', 'history', 'compaction'];

const TAB_LABELS: Record<EpicTab, string> = {
  tasks: 'Tasks',
  docs: 'Docs',
  history: 'History',
  compaction: 'Compaction',
};

const LEVEL_BADGE = { warning: 'warning', critical: 'error' } as const;

/** The planner states that need the user. */
const PLANNER_BADGE: Partial<Record<PlannerState, 'warning' | 'error'>> = { failed: 'error', stopped: 'warning' };

export const PLANNER_TIP =
  'An agent in a workspace of the primary repository that splits the goal into tasks, keeps the docs current, and hears when the tasks finish. It runs as [epics] interface and agent say.';

export const PLANNER_STARTS_TIP =
  'Lets the planner start tasks, add reviews, switch providers on usage holds and request another resolution when a task in this epic needs help with conflicts. Leave off to keep new tasks as drafts for you to start.';

interface Props {
  epic: EpicView;
  now: number;
  send: (msg: ClientMessage) => void;
  /** Its sections' state, which the Epics page's keys share. */
  page: EpicPageState;
  /** A task's row, as the Tasks tab lists it. */
  taskRow: (task: Task) => ReactNode;
  /** Opens the New task form, preset to this epic. */
  onNewTask: () => void;
  /** Its group actions, shared with the Epics list's keys. */
  actions: EpicActions;
  /** Runs a key table action, confirming first as its key does; `overrides` name the item and section. */
  run: RunAction;
  /** The section with focus, whose selection shows. */
  section: string | null;
  /** Leads back to the list, where it doesn't show beside it. */
  back: ReactNode;
  /** Shows a pane in its window. */
  onGoToPane: (paneId: string) => void;
  /** Reports the planner terminal's Fit to this screen while it offers it. */
  onPlannerClaim: (claim: { fit: () => void } | null) => void;
}

/** Runs an action of the Epics page's key table, as a button does. */
export type RunAction = (action: string, overrides?: Partial<EpicsCtx>) => void;

/** Keeps a control's Enter and Space from reaching the row around it; other keys go on to the page. */
const stopActivation = (e: React.KeyboardEvent) => {
  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
};

/** Where a planner stands: a badge if it failed or stopped, else plain text. */
export function PlannerStatus({ state }: { state: PlannerState }) {
  const variant = PLANNER_BADGE[state];
  const label = PLANNER_STATE_LABELS[state];
  return variant ? (
    <Badge label={label} variant={variant} />
  ) : (
    <Text type="supporting" color="secondary">
      {label}
    </Text>
  );
}

/** The estimated included tokens: plain text, or a warning or critical badge past `[epics] context-warn-tokens`. */
export function EpicTokens({ tokens, label }: { tokens: number; label?: string }) {
  const warn = useStore((s) => s.config?.epic_context_warn_tokens ?? 40000);
  const level = tokenLevel(tokens, warn);
  const text = label ?? formatTokens(tokens);
  return (
    <Tooltip content={TOKENS_TIP}>
      <span className="inline-flex" data-epic-tokens={tokens} data-epic-token-level={level}>
        {level === 'normal' ? (
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {text}
          </Text>
        ) : (
          <Badge variant={LEVEL_BADGE[level]} label={text} />
        )}
      </span>
    </Tooltip>
  );
}

/** An epic's page: where it stands, its group actions, its tasks, its docs, and their history. */
export function EpicPage(props: Props) {
  const { epic, actions } = props;
  return (
    <>
      <EpicPageContent {...props} />
      {actions.plannerDialogOpen && <PlannerDialog epic={epic} actions={actions} />}
    </>
  );
}

function EpicPageContent({
  epic,
  now,
  send,
  page,
  taskRow,
  onNewTask,
  actions: epicActions,
  run,
  section,
  back,
  onGoToPane,
  onPlannerClaim,
}: Props) {
  const { mine, status, closed, planner, error } = epicActions;
  const plannerTarget = planner.pane ?? planner.shell;
  const showPlanner = () => {
    if (plannerTarget) return run('epic-planner-pane');
    const section = document.querySelector<HTMLElement>(`[data-epic-page="${epic.id}"] [data-epic-planner]`);
    section?.scrollIntoView({ block: 'nearest' });
    const control = section?.querySelector<HTMLElement>('button[data-page-action]:not(:disabled)');
    (control ?? section?.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
  };
  const { groups, tab } = page;
  const progress = epicProgress(mine);
  const panel = useId();
  const compaction = epic.compaction;
  const { editor } = page;

  const actions = (
    <HStack ref={epicActions.trackActions} gap={2} wrap="wrap" role="group" aria-label="Epic actions" data-epic-actions>
      <Button
        label="Docs"
        size="sm"
        variant="secondary"
        data-page-action="epic-section-docs"
        onClick={() => run('epic-section-docs')}
      />
      <Button
        label="Planner"
        size="sm"
        variant="secondary"
        tooltip={
          planner.pane ? "Goes to the planner's pane" : plannerTarget ? "Goes to the planner's window" : undefined
        }
        data-page-action="epic-planner-pane"
        onClick={showPlanner}
      />
      {!closed && (
        <Button
          label="New task"
          icon={<Plus />}
          size="sm"
          variant="primary"
          data-page-action="epic-new-task"
          onClick={onNewTask}
        />
      )}
      {!closed && epicActions.drafts.length > 0 && (
        <Button
          label="Start all"
          size="sm"
          variant="primary"
          tooltip="Starts every draft. Tasks waiting for others stay blocked until their pull requests merge or their reports are accepted."
          isDisabled={!epicActions.canStartAll}
          data-page-action="epic-start-all"
          onClick={() => run('epic-start-all')}
        />
      )}
      {!closed && epicActions.open.length > 0 && (
        <Button
          label="Cancel all"
          size="sm"
          variant="secondary"
          isDisabled={!epicActions.canCancelAll}
          data-page-action="epic-cancel-all"
          onClick={() => run('epic-cancel-all')}
        />
      )}
      {!closed && (
        <Button
          label="Close"
          size="sm"
          variant="secondary"
          isDisabled={!epicActions.canClose}
          data-page-action="epic-close"
          onClick={() => run('epic-close')}
        />
      )}
      {closed && (
        <Button
          label="Reopen"
          size="sm"
          variant="secondary"
          isDisabled={!epicActions.canReopen}
          data-page-action="epic-reopen"
          onClick={() => run('epic-reopen')}
        />
      )}
      {epicActions.deleteReason && !epicActions.deleting ? (
        <Text type="supporting" color="secondary">
          {epicActions.deleteReason}
        </Text>
      ) : (
        // Pending, it keeps its label and focus, for a retry after a refusal; `run` ignores it.
        <Button
          label={epicActions.deleting ? `Deleting E${epic.id}…` : 'Delete'}
          icon={epicActions.deleting ? <Spinner size="sm" aria-hidden /> : undefined}
          size="sm"
          variant="ghost"
          aria-busy={epicActions.deleting || undefined}
          aria-disabled={epicActions.deleting || undefined}
          data-page-action="epic-delete"
          onClick={() => run('epic-delete')}
        />
      )}
      {epicActions.deleting && (
        <VisuallyHidden>
          <span role="status">{`Deleting E${epic.id}…`}</span>
        </VisuallyHidden>
      )}
    </HStack>
  );

  const toReview = compaction?.phase === 'review';
  if (editor.pane) {
    const pane = editor.pane;
    return (
      <VStack gap={0} className="min-h-0 min-w-0 flex-1" data-epic-page={epic.id} data-epic-editor>
        {back && <div className="px-4 pt-2">{back}</div>}
        <HStack gap={2} vAlign="center" className="border-b border-border px-4 py-2">
          <Text type="large" hasTabularNumbers maxLines={1} className="min-w-0 flex-1">
            E{epic.id} {epic.title}
          </Text>
          <Button
            label="Go to window"
            size="sm"
            variant="ghost"
            tooltip="Shows the epic's docs window, with this editor over it"
            data-epic-docs-window={pane.id}
            data-page-action="epic-editor-window"
            onClick={() => run('epic-editor-window', { section: 'detail', inDetail: true, inEditorBar: true })}
          />
          <Button
            label="Close"
            size="sm"
            variant="secondary"
            data-epic-editor-close
            data-page-action="epic-editor-close"
            onClick={() => run('epic-editor-close', { section: 'detail', inDetail: true, inEditorBar: true })}
          />
        </HStack>
        {/* The pages leave their keys to the editor; the prefix still works. */}
        <div className="relative min-h-0 flex-1" data-page-editor={pane.id}>
          {editor.held && (
            <NativeEditor
              paneId={pane.id}
              state={pane.editor}
              visible
              focused
              config={editor.config}
              send={send}
              onActivate={() => {}}
            />
          )}
        </div>
      </VStack>
    );
  }

  return (
    <AgentSplit
      data-epic-page={epic.id}
      details={{ 'data-epic-details': '' }}
      scrollsToAgent
      agent={
        // Not once its agent is gone, though its pane may stay.
        planner.state === 'running' &&
        planner.pane && (
          <TaskAgent
            key={planner.pane.id}
            role="Planner"
            agent={planner.ws ? workspaceAgentLabel(planner.ws) : null}
            paneId={planner.pane.id}
            send={send}
            onGoToPane={onGoToPane}
            openAction="epic-planner-open"
            chatAction="epic-planner-chat"
            fitAction="epic-planner-fit"
            run={run}
            onClaim={onPlannerClaim}
          />
        )
      }
    >
      {back}
      <VStack gap={1}>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Text type="large" hasTabularNumbers className="min-w-0 [overflow-wrap:anywhere]">
            E{epic.id} {epic.title}
          </Text>
          <EpicTokens tokens={epic.tokens} />
          {compaction && (
            <HStack gap={1} vAlign="center">
              <Button
                label={
                  toReview ? 'Compaction' : `Compaction: ${COMPACTION_PHASE_LABELS[compaction.phase].toLowerCase()}`
                }
                size="sm"
                variant="ghost"
                data-epic-compaction-link
                data-page-action="epic-section-compaction"
                onClick={() => run('epic-section-compaction')}
              />
              {toReview && (
                <Badge label={COMPACTION_PHASE_LABELS.review} variant="warning" data-epic-compaction-badge />
              )}
            </HStack>
          )}
        </HStack>
        <HStack gap={1.5} vAlign="center" data-epic-status={status}>
          <StatusDot {...shapeDot(EPIC_SHAPE[status])} label={EPIC_STATUS_LABELS[status]} aria-hidden />
          <Text type="supporting" color="secondary" data-epic-progress>
            {EPIC_STATUS_LABELS[status]} · {progressText(progress)} · created {formatSince(epic.created_at, now)} ago
            {epic.closed_at != null && ` · closed ${formatSince(epic.closed_at, now)} ago`}
          </Text>
        </HStack>
      </VStack>
      {error && (
        <div data-epic-error>
          <Banner
            status="error"
            title={error.title}
            description={error.description}
            onDismiss={epicActions.clearError}
          />
        </div>
      )}
      {actions}
      <PlannerSection epic={epic} actions={epicActions} run={run} />
      {/* After the planner while stacked. */}
      <div className="order-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        <TabList
          role="tablist"
          value={tab}
          onChange={(value) => page.setTab(value as EpicTab)}
          aria-label="Epic sections"
        >
          {page.tabs.map((name) => (
            <Tab
              key={name}
              value={name}
              label={
                name === 'tasks'
                  ? `Tasks (${mine.length})`
                  : name === 'docs'
                    ? `Docs (${epic.docs.length})`
                    : TAB_LABELS[name]
              }
              panelId={panel}
              data-page-action={`epic-section-${name}`}
            />
          ))}
        </TabList>
        {/* A section of the Epics page's keys: 1–4 and Tab reach it. */}
        <div id={panel} role="tabpanel" aria-label={tab} className="min-w-0" tabIndex={-1} data-page-section={tab}>
          {tab === 'tasks' && (
            <VStack gap={2} data-epic-tasks>
              {mine.length ? (
                // Spaced as on the Tasks page.
                <VStack gap={3}>
                  <TaskGroups
                    groups={groups}
                    row={taskRow}
                    folded={page.folded}
                    onFold={page.toggleFold}
                    focusGroup={page.task ? null : groups[0][0]}
                  />
                </VStack>
              ) : (
                <EmptyState
                  icon={<Icon icon={ListTodo} size="lg" color="secondary" />}
                  title="No tasks yet"
                  description={
                    closed
                      ? 'Reopen the epic to add tasks to it.'
                      : 'Tasks in this epic get its docs in every prompt. Create one here, or with oodi task create --epic.'
                  }
                />
              )}
            </VStack>
          )}
          {tab === 'docs' && <EpicDocs epic={epic} page={page} focused={section === 'docs'} run={run} />}
          {tab === 'compaction' && compaction && (
            <CompactionCard
              compaction={compaction}
              review={page.compaction}
              focused={section === 'compaction'}
              run={run}
            />
          )}
          {tab === 'history' && (
            <EpicHistory epic={epic} now={now} page={page} focused={section === 'history'} run={run} />
          )}
        </div>
      </div>
    </AgentSplit>
  );
}

function plannerStartLabels({ state, ws }: EpicActions['planner']) {
  const label = state === 'none' ? 'Start planner' : state === 'failed' ? 'Retry setup' : 'Start new agent';
  const tip =
    state === 'none'
      ? undefined
      : state === 'failed'
        ? `Sets up W${ws?.id} again, with a new planner.`
        : `Starts a new planner agent in W${ws?.id}.`;
  return { label, tip };
}

/** Where the epic's planner works and whether its agent runs, or a button to start one. */
function PlannerSection({
  epic,
  actions,
  run,
}: {
  epic: EpicView;
  actions: EpicActions;
  run: (action: string) => void;
}) {
  const { ws, pane, state } = actions.planner;
  const closed = epic.state === 'closed';
  const { label, tip } = plannerStartLabels(actions.planner);
  const action = state === 'failed' ? 'epic-planner-retry' : 'epic-start-planner';
  const busy = actions.isBusy('start_planner');
  const facts: [string, React.ReactNode][] = ws
    ? [
        [
          'Workspace',
          <HStack key="ws" gap={2} vAlign="center" wrap="wrap">
            <Link href={workspacePath(ws.id)} as={RouterLink} data-epic-planner-workspace={ws.id}>
              W{ws.id}
            </Link>
            {ws.worktree && (
              <Text type="supporting" color="secondary" className="btm-mono min-w-0 break-all">
                {ws.worktree}
              </Text>
            )}
          </HStack>,
        ],
        [
          'Agent',
          <HStack key="agent" gap={2} vAlign="center" wrap="wrap">
            <Text type="supporting">{workspaceAgentLabel(ws) ?? 'None'}</Text>
            {state === 'running' && <AgentStatusBadge status={pane?.agent_status} />}
            {pane ? (
              <Button
                label="Go to pane"
                size="sm"
                variant="ghost"
                data-epic-planner-pane={pane.id}
                data-page-action="epic-planner-pane"
                onClick={() => run('epic-planner-pane')}
              />
            ) : (
              actions.planner.shell && (
                <Button
                  label="Go to window"
                  size="sm"
                  variant="ghost"
                  tooltip="Shows the planner's workspace window"
                  data-epic-planner-window={actions.planner.shell.id}
                  data-page-action="epic-planner-pane"
                  onClick={() => run('epic-planner-pane')}
                />
              )
            )}
          </HStack>,
        ],
        ['May start tasks', <Text key="starts">{epic.planner_starts ? 'Yes' : 'No'}</Text>],
      ]
    : [['Repository', epic.repo && <Text className="btm-mono min-w-0 break-all">{epic.repo}</Text>]];
  if (!ws && epic.planner_agent) {
    facts.push(['Agent', <Text className="min-w-0 break-all">{agentLabel(epic.planner_agent)}</Text>]);
  }
  const problem = ws?.phase === 'error' ? ws.error : state === 'stopped' ? ws?.agent?.error : null;
  return (
    <VStack gap={2} data-epic-planner={state}>
      <HStack gap={2} vAlign="center" wrap="wrap">
        <Text type="label">Planner</Text>
        <InfoTip label="About the planner" content={PLANNER_TIP} />
        <PlannerStatus state={state} />
      </HStack>
      {facts.map(
        ([label, value]) =>
          value && (
            <HStack key={label} gap={2} vAlign="center">
              <Text type="supporting" color="secondary" className="w-28 shrink-0">
                {label}
              </Text>
              {value}
            </HStack>
          ),
      )}
      {problem && (
        <Text type="supporting" color="secondary" className="[overflow-wrap:anywhere]">
          {problem}
        </Text>
      )}
      {closed && state === 'none' && (
        <Text type="supporting" color="secondary">
          Reopen the epic to start a planner.
        </Text>
      )}
      {actions.plannerStartable && (
        <HStack>
          <Button
            label={label}
            size="sm"
            variant="secondary"
            tooltip={tip}
            isDisabled={!actions.canStartPlanner}
            isLoading={busy}
            data-page-action={action}
            onClick={() => run(action)}
          />
        </HStack>
      )}
    </VStack>
  );
}

function revealPlannerError(banner: HTMLDivElement | null) {
  banner?.scrollIntoView({ block: 'nearest' });
}

function PlannerDialog({ epic, actions }: Pick<Props, 'epic' | 'actions'>) {
  const { label, tip } = plannerStartLabels(actions.planner);
  const narrow = useMediaQuery(NARROW_QUERY);
  const { needsRepo, closePlannerDialog: close } = actions;
  const [repo, setRepo] = useState('');
  const [starts, setStarts] = useState(epic.planner_starts);
  const [selection, setSelection] = useState(epic.planner_agent);
  const fallback = useDefaultPlannerAgent();
  const agent = selection ?? fallback;
  const models = useAgentModels(true, [agent.cli]);
  const [error, setError] = useState<string | null>(null);
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      fields.current?.querySelector<HTMLElement>('input, [role="combobox"]')?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  const missing = needsRepo && !repo.trim();
  const submit = async () => {
    if (missing || !actions.canStartPlanner) return;
    setError(null);
    const started = await actions.act(
      {
        type: 'start_planner',
        ...(needsRepo && { repo: repo.trim() }),
        planner_starts: starts,
        agent: agent.cli,
        ...(agent.model && { model: agent.model }),
        ...(agent.effort && { effort: agent.effort }),
      },
      "Can't start the planner",
      (message) => {
        if (!fields.current) return false;
        setError(message);
        return true;
      },
    );
    if (started) close();
  };
  const onOpenChange = (open: boolean) => {
    if (!open) close();
  };
  return (
    <Dialog
      isOpen
      onOpenChange={onOpenChange}
      purpose="form"
      {...dialogSize('M', { fullscreen: narrow })}
      onKeyDownCapture={submitKey(submit)}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (layerTakesEscape(e)) return;
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      }}
    >
      <Layout
        header={<DialogHeader title={label} onOpenChange={onOpenChange} />}
        content={
          <LayoutContent padding={4}>
            <VStack gap={3} ref={fields}>
              {tip && (
                <HStack gap={1} vAlign="center">
                  <Text type="label">Workspace W{actions.planner.ws?.id}</Text>
                  <InfoTip label="About the workspace" content={tip} />
                </HStack>
              )}
              {needsRepo && (
                <RepoField
                  value={repo}
                  onChange={setRepo}
                  label="Primary repository"
                  tooltip="Where the planner works: a new workspace there. It becomes the epic's primary repository."
                />
              )}
              <AgentFields label="Planner" agent={agent} models={models[agent.cli]} onChange={setSelection} />
              <Switch
                label="Planner may start tasks"
                labelTooltip={PLANNER_STARTS_TIP}
                value={starts}
                onChange={setStarts}
              />
              {error && (
                <Banner
                  ref={revealPlannerError}
                  role="alert"
                  status="error"
                  title="Can't start the planner"
                  description={error}
                />
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider>
            <HStack gap={2} hAlign="between" vAlign="center" wrap="wrap" data-form-footer>
              <SubmitHint label={label.toLowerCase()} />
              <HStack gap={2} className="ml-auto">
                <Button label="Cancel" variant="secondary" onClick={close} />
                <Button
                  label={label}
                  variant="primary"
                  isDisabled={missing || actions.isBusy('close')}
                  isLoading={actions.isBusy('start_planner')}
                  onClick={() => void submit()}
                />
              </HStack>
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

/** What the page keeps per epic: the shown section and what each selects. */
interface PageSelection {
  epic: number | undefined;
  tab: EpicTab;
  /** The selected task, doc, and commit, and where each was, for when it goes. */
  task: number | null;
  at: number;
  doc: string | null;
  docAt: number;
  commit: string | null;
  commitAt: number;
  /** The commit whose diff shows. */
  expanded: string | null;
  /** The New doc dialog is open. */
  creating: boolean;
  /** Docs whose switch awaits its result. */
  pending: readonly string[];
}

const blank = (epic: number | undefined, task: number | null = null): PageSelection => ({
  epic,
  tab: 'tasks',
  task,
  at: 0,
  doc: null,
  docAt: 0,
  commit: null,
  commitAt: 0,
  expanded: null,
  creating: false,
  pending: [],
});

/** The item now `at` where the selected one was, if it went. */
const nearest = <T,>(items: readonly T[], found: T | undefined, at: number) =>
  found ?? items[Math.min(at, items.length - 1)];

/**
 * The epic page's state, held by the Epics page so its keys share it: the
 * shown section (`tab`), the selected task, doc, and commit, the history,
 * the compaction's review, and the docs editor. All start over when another
 * epic is selected; setters apply only while the epic that made them is.
 */
export function useEpicPage(
  epic: EpicView | undefined,
  actions: EpicActions,
  request: (msg: ClientMessage) => Promise<string | null>,
  /** The task to start with, when Back returns to the page. */
  startTask: number | null = null,
) {
  const id = epic?.id;
  const { mine, act, isBusy } = actions;
  const [state, setState] = useState<PageSelection>(() => blank(id, startTask));
  const fresh = state.epic === id ? state : blank(id);
  if (fresh !== state) setState(fresh);
  const update = (change: (s: PageSelection) => Partial<PageSelection>) =>
    setState((s) => (s.epic === id ? { ...s, ...change(s) } : s));
  const tabs = EPIC_TABS.filter((name) => name !== 'compaction' || !!epic?.compaction);
  // A compaction that ended leaves its section for History.
  if (fresh.tab === 'compaction' && epic && !epic.compaction) setState({ ...fresh, tab: 'history' });
  const tab = tabs.includes(fresh.tab) ? fresh.tab : 'history';
  const setTab = (tab: EpicTab) => update(() => ({ tab }));
  // In plan order within each group: a planner creates tasks in the order they run.
  const groups = useMemo(() => groupTasks(mine, { order: 'oldest' }), [mine]);
  const [folded, setFolded] = useFoldedGroups(`oodi.epics.${id}.tasks.folded`);
  const toggleFold = (group: TaskGroup) => {
    const next = new Set(folded);
    if (!next.delete(group)) next.add(group);
    setFolded(next);
  };
  const order = useMemo(
    () => groups.flatMap(([group, members]) => (folded.has(group) ? [] : members)),
    [groups, folded],
  );
  const task = nearest(
    order,
    order.find((t) => t.id === fresh.task),
    fresh.at,
  );
  const editor = useDocsEditor(id, state.epic === id);

  // Docs, in the order shown: included, then by reference.
  const allDocs = epic?.docs;
  const docs = useMemo(
    () => [...(allDocs ?? []).filter((d) => d.included), ...(allDocs ?? []).filter((d) => !d.included)],
    [allDocs],
  );
  const doc = nearest(
    docs,
    docs.find((d) => d.path === fresh.doc),
    fresh.docAt,
  );
  const selectDoc = (path: string) => update(() => ({ doc: path, docAt: docs.findIndex((d) => d.path === path) }));
  const compacting = epic?.compaction
    ? `compact-${epic.compaction.number} is under way: accept or discard it in Compaction first`
    : null;
  /** Starts compacting a doc (selecting it), else every included one; true once it started. The caller shows it. */
  const compact = async (doc?: string) => {
    if (doc !== undefined) selectDoc(doc);
    return act({ type: 'compact', doc }, "Can't start compacting");
  };
  const openDoc = async (path: string) => {
    update(() => ({ tab: 'docs', doc: path, docAt: docs.findIndex((d) => d.path === path) }));
    if (await act({ type: 'open_doc', doc: path }, `Can't open ${path}`)) editor.open();
  };
  const toggle = async (doc: Doc) => {
    if (id === undefined) return;
    // The doc toggled is the one selected, so focus follows it to the other list.
    update((s) => ({
      pending: [...s.pending, doc.path],
      doc: doc.path,
      docAt: docs.findIndex((d) => d.path === doc.path),
    }));
    const failure = await request({
      type: 'epic_action',
      id,
      action: doc.included ? { type: 'reference', doc: doc.path } : { type: 'include', doc: doc.path },
    });
    update((s) => ({ pending: s.pending.filter((path) => path !== doc.path) }));
    if (failure) useStore.getState().showToast(`Can't change ${doc.path}: ${failure}`, 'error');
  };
  const included = docs.filter((d) => d.included);

  // The folder's commits, read while History shows, again with each new head.
  const [log, setLog] = useState<{ epic: number; result: GitLogResult | null; error: string | null } | null>(null);
  const historyShown = tab === 'history';
  const head = epic?.head;
  useEffect(() => {
    if (id === undefined || !historyShown) return;
    let current = true;
    fetchJson<GitLogResult>(`/api/epics/${id}/history`)
      .then((result) => current && setLog({ epic: id, result, error: null }))
      .catch((failure: Error) => current && setLog({ epic: id, result: null, error: failure.message }));
    return () => {
      current = false;
    };
  }, [id, head, historyShown]);
  const shownLog = log?.epic === id ? log : null;
  const commits = useMemo(() => shownLog?.result?.commits ?? [], [shownLog]);
  const commit = nearest(
    commits,
    commits.find((c) => c.id === fresh.commit),
    fresh.commitAt,
  );
  const revert = async (commit: GitLogCommit) => {
    if (id === undefined) return;
    const failure = await request({ type: 'epic_action', id, action: { type: 'revert', commit: commit.id } });
    if (failure) useStore.getState().showToast(`Can't revert: ${failure}`, 'error');
    else useStore.getState().showToast(`Reverted ${commit.short_id}: ${commit.summary}`, 'success');
  };

  const compaction = useCompactionReview(epic);
  const number = epic?.compaction?.number;

  return {
    tab,
    tabs,
    /** Shows a section of this epic: one that another is selected since gets none. */
    setTab,
    groups,
    folded,
    toggleFold,
    order,
    task,
    selectTask: (task: Task) => update(() => ({ task: task.id, at: order.indexOf(task) })),
    editor,
    docs: {
      list: docs,
      included,
      /** The selected doc. */
      doc,
      select: selectDoc,
      pending: fresh.pending,
      creating: fresh.creating,
      setCreating: (creating: boolean) => update(() => ({ creating })),
      /** Opens a doc in the editor on the page. */
      open: openDoc,
      create: async (path: string) => {
        if (id === undefined) return null;
        const failure = await request({ type: 'epic_action', id, action: { type: 'new_doc', doc: path } });
        if (!failure) void openDoc(path);
        return failure;
      },
      toggle,
      /** Why no compaction can start, while one is under way. */
      compacting,
      canCompact: !compacting && !isBusy('compact'),
      compact,
      confirmCompactAll: (): ConfirmSpec => ({
        title: `Compact E${id}'s docs?`,
        description: `An agent rewrites ${included.length === 1 ? 'the included doc' : `the ${included.length} included docs`} (${included.map((d) => d.path).join(', ')}) shorter in a worktree of the folder, docs people wrote too. You review the diff and its token counts before anything changes.`,
        actionLabel: 'Compact',
        actionVariant: 'primary',
        subject: `compact-all-${id}`,
      }),
    },
    history: {
      commits,
      loaded: !!shownLog?.result,
      error: shownLog?.error ?? null,
      truncated: !!shownLog?.result?.truncated,
      /** The selected commit. */
      commit,
      select: (commit: GitLogCommit) => update(() => ({ commit: commit.id, commitAt: commits.indexOf(commit) })),
      expanded: fresh.expanded,
      /** Shows or hides a commit's diff, selecting it. */
      toggleDiff: (commit: GitLogCommit) =>
        update((s) => ({
          commit: commit.id,
          commitAt: commits.indexOf(commit),
          expanded: s.expanded === commit.id ? null : commit.id,
        })),
      revert,
      confirmRevert: (commit: GitLogCommit): ConfirmSpec => ({
        title: `Revert ${commit.short_id}?`,
        description: `Undoes “${commit.summary}” with a new commit, keeping later edits. It's refused if later edits changed the same lines.`,
        actionLabel: 'Revert',
        subject: `revert-${commit.id}`,
      }),
    },
    compaction: {
      ...compaction,
      /** An Accept or Discard awaits its result. */
      busy: isBusy('accept') || isBusy('discard'),
      accept: async () => {
        const accept = compaction.acceptance();
        if (!accept) return;
        if (await act({ type: 'accept', ...accept }, "Can't accept the compaction"))
          useStore.getState().showToast(`Accepted compact-${accept.number}`, 'success');
      },
      discard: () => number !== undefined && void act({ type: 'discard', number }, "Can't discard the compaction"),
      confirmDiscard: (): ConfirmSpec => ({
        title: `Discard compact-${number}?`,
        description:
          'Stops its agent, closes its window, and deletes its worktree and branch. The docs stay as they are.',
        actionLabel: 'Discard',
        subject: `discard-${id}-${number}`,
      }),
    },
  };
}

export type EpicPageState = ReturnType<typeof useEpicPage>;

/**
 * The native editor of the epic's docs window, shown on its page once a doc
 * opens there, until the editor is hidden (in any tab), another epic is
 * selected, or the Epics tab is left. `pane` is set while shown; `held` once
 * the window view left the pane's editor to the page, so the tab has one
 * editor per pane.
 */
function useDocsEditor(id: number | undefined, current: boolean) {
  const [editing, setEditing] = useState<number | null>(null);
  // The selected epic now, for openers that finish after another is selected.
  const selected = useRef(id);
  selected.current = current ? id : undefined;
  const pane = useStore((s) => (id === undefined ? undefined : docsPane(s.allSessions, id)));
  const config = useStore((s) => s.config);
  const { pathname } = useLocation();
  const shown = current && editing === id && parsePagePath(pathname)?.page === 'epics' && !!pane?.editor.shown;
  const paneId = shown ? pane?.id : undefined;
  const held = useStore((s) => !!paneId && s.pageEditorPaneId === paneId);
  useEffect(() => {
    if (editing !== null && !shown) setEditing(null);
  }, [editing, shown]);
  useEffect(() => {
    if (!paneId) return;
    useStore.getState().setPageEditorPaneId(paneId);
    return () => {
      if (useStore.getState().pageEditorPaneId === paneId) useStore.getState().setPageEditorPaneId(null);
    };
  }, [paneId]);
  return {
    pane: shown ? pane : undefined,
    held,
    config,
    /** Shows this epic's editor, unless another epic is selected since. */
    open: () => {
      if (id !== undefined && selected.current === id) setEditing(id);
    },
  };
}

/** The docs in prompt order, included ones apart from those by reference, each with its switch. */
function EpicDocs({
  epic,
  page,
  focused,
  run,
}: {
  epic: EpicView;
  page: EpicPageState;
  /** The section has focus: its selection shows. */
  focused: boolean;
  run: RunAction;
}) {
  const { docs } = page;
  const { compacting, included } = docs;
  const referenced = docs.list.filter((d) => !d.included);
  const scoped = (docTo?: string): Partial<EpicsCtx> => ({ section: 'docs', docTo });
  const row = (doc: Doc) => (
    <ListItem
      key={doc.path}
      data-epic-doc={doc.path}
      data-page-section-focus={doc === docs.doc || undefined}
      isSelected={focused && doc === docs.doc}
      // Only the name opens the doc: the row holds its own controls.
      label={
        <Link
          type="inherit"
          color="inherit"
          className="btm-mono text-start [overflow-wrap:anywhere]"
          data-page-action="epic-doc-open"
          onClick={() => run('epic-doc-open', scoped(doc.path))}
        >
          {doc.path}
        </Link>
      }
      description={doc.first_line || undefined}
      // On narrow screens `endContent` wraps below the name.
      className="max-md:flex-wrap max-md:gap-y-1 max-md:*:last:basis-full"
      endContent={
        // Enter on these isn't the page's Enter, which opens the doc.
        <HStack
          gap={3}
          vAlign="center"
          className="shrink-0 max-md:shrink max-md:flex-wrap max-md:gap-x-1.5"
          onKeyDown={stopActivation}
        >
          <Text type="supporting" color="secondary" hasTabularNumbers data-epic-doc-tokens={doc.tokens}>
            {formatTokens(doc.tokens)}
          </Text>
          <Button
            label="Compact"
            size="sm"
            variant="ghost"
            isDisabled={!docs.canCompact}
            tooltip={compacting ?? `An agent rewrites ${doc.path} shorter, for you to review`}
            data-page-action="epic-doc-compact"
            onClick={() => run('epic-doc-compact', scoped(doc.path))}
          />
          <Switch
            label="Included"
            size="sm"
            value={doc.included}
            isLoading={docs.pending.includes(doc.path)}
            data-page-action="epic-doc-include"
            onChange={() => run('epic-doc-include', scoped(doc.path))}
          />
        </HStack>
      }
    />
  );
  return (
    <VStack gap={4} data-epic-docs>
      <NewDocDialog isOpen={docs.creating} onClose={() => docs.setCreating(false)} create={docs.create} />
      <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
        <Text type="supporting" color="secondary" className="min-w-0 flex-1">
          Click a doc's name to edit it here, in the native editor of the epic's docs window. oodi commits edits once
          the folder is quiet for 10 seconds.
        </Text>
        <Button
          label="New doc"
          icon={<Plus />}
          size="sm"
          variant="secondary"
          data-page-action="epic-doc-new"
          onClick={() => run('epic-doc-new', scoped())}
        />
      </HStack>
      <List
        density="compact"
        data-epic-docs-included
        header={
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Text type="label">Included</Text>
            <InfoTip
              label="About included docs"
              content="Quoted in full in every prompt of the epic's agents, in link order: index.md first, then what it links to, then docs nothing links to, by name."
            />
            <EpicTokens tokens={epic.tokens} />
            {included.length > 0 && (
              <Button
                label="Compact all"
                size="sm"
                variant="secondary"
                className="ml-auto"
                isDisabled={!docs.canCompact}
                tooltip={compacting ?? 'An agent rewrites every included doc shorter, for you to review'}
                data-page-action="epic-docs-compact-all"
                onClick={() => run('epic-docs-compact-all', scoped())}
              />
            )}
          </HStack>
        }
      >
        {included.map(row)}
      </List>
      {included.length === 0 && (
        <Text type="supporting" color="secondary">
          No doc is included: prompts list them all by path and first line.
        </Text>
      )}
      {referenced.length > 0 && (
        <List
          density="compact"
          data-epic-docs-referenced
          header={
            <HStack gap={2} vAlign="center">
              <Text type="label">By reference</Text>
              <InfoTip
                label="About docs by reference"
                content="Listed in prompts by path and first line only, for agents to read when they need them. Their tokens don't count toward the total."
              />
            </HStack>
          }
        >
          {referenced.map(row)}
        </List>
      )}
      {epic.docs.length === 0 && (
        <EmptyState
          icon={<Icon icon={FileText} size="lg" color="secondary" />}
          title="No docs"
          description="The epic's folder has no Markdown docs."
        />
      )}
      {epic.dir && (
        <Text type="supporting" color="secondary" className="btm-mono [overflow-wrap:anywhere]">
          {epic.dir}
        </Text>
      )}
    </VStack>
  );
}

/** Names a new doc. */
function NewDocDialog({
  isOpen,
  onClose,
  create,
}: {
  isOpen: boolean;
  onClose: () => void;
  create: (doc: string) => Promise<string | null>;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    if (isOpen) {
      setName('');
      setError(null);
    }
  }, [isOpen]);
  // Normalized once, so the editor opens the doc the server creates.
  const path = docName(name);
  const submit = async () => {
    if (!path || submitting) return;
    setSubmitting(true);
    const failure = await create(path);
    setSubmitting(false);
    if (failure) setError(failure);
    else onClose();
  };
  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
      purpose="form"
      {...dialogSize('S')}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (layerTakesEscape(e)) return;
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
        // From the field only: Enter on a button presses it.
        if (e.key === 'Enter' && (e.target as Element).tagName === 'INPUT') {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <Layout
        header={<DialogHeader title="New doc" onOpenChange={(value) => !value && onClose()} />}
        content={
          <LayoutContent padding={4}>
            <VStack gap={3}>
              <TextInput
                label="Path"
                isRequired
                labelTooltip="Relative to the epic's folder, such as design.md or specs/api.md. Link it from index.md to quote it in that order; docs nothing links to come last."
                value={name}
                onChange={setName}
                placeholder="design.md"
                controlClassName="btm-mono"
                hasAutoFocus
              />
              {error && <Banner status="error" title="Can't create the doc" description={error} />}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider>
            <HStack gap={2} hAlign="end">
              <Button label="Cancel" variant="secondary" isDisabled={submitting} onClick={onClose} />
              <Button
                label="Create and edit"
                variant="primary"
                isDisabled={!path}
                isLoading={submitting}
                onClick={() => void submit()}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

/** The folder's commits, newest first, each with its diff and a revert. */
function EpicHistory({
  epic,
  now,
  page,
  focused,
  run,
}: {
  epic: EpicView;
  now: number;
  page: EpicPageState;
  /** The section has focus: its selection shows. */
  focused: boolean;
  run: RunAction;
}) {
  const { history } = page;
  if (history.error) return <Banner status="error" title="Can't read the epic's history" description={history.error} />;
  if (!history.loaded) return null;
  return (
    <VStack gap={2} data-epic-history>
      <List density="compact">
        {history.commits.map((commit) => (
          <VStack key={commit.id} gap={1}>
            <ListItem
              data-epic-commit={commit.id}
              data-page-action="epic-commit-diff"
              data-page-section-focus={commit === history.commit || undefined}
              data-epic-commit-expanded={history.expanded === commit.id || undefined}
              isSelected={focused ? commit === history.commit : history.expanded === commit.id}
              label={commit.summary}
              description={
                <Text type="supporting" color="secondary" hasTabularNumbers>
                  <span className="btm-mono">{commit.short_id}</span> · {commit.author} ·{' '}
                  {formatSince(commit.timestamp, now)} ago
                </Text>
              }
              onClick={() => run('epic-commit-diff', { section: 'history', commitTo: commit.id })}
              endContent={
                // The first commit created the folder, so there's nothing to revert to.
                commit.parents.length > 0 ? (
                  <span onClick={(e) => e.stopPropagation()} onKeyDown={stopActivation}>
                    <Button
                      label="Revert"
                      size="sm"
                      variant="ghost"
                      data-page-action="epic-commit-revert"
                      onClick={() => run('epic-commit-revert', { section: 'history', commitTo: commit.id })}
                    />
                  </span>
                ) : undefined
              }
            />
            {history.expanded === commit.id && <CommitDiff epic={epic.id} commit={commit.id} />}
          </VStack>
        ))}
      </List>
      {history.truncated && (
        <Text type="supporting" color="secondary">
          Older commits aren't listed. The folder is a Git repository: {epic.dir}
        </Text>
      )}
    </VStack>
  );
}

function CommitDiff({ epic, commit }: { epic: number; commit: string }) {
  const [diff, setDiff] = useState<GitCommitDiffResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    fetchJson<GitCommitDiffResult>(`/api/epics/${epic}/history/${commit}`)
      .then((result) => current && setDiff(result))
      .catch((failure: Error) => current && setError(failure.message));
    return () => {
      current = false;
    };
  }, [epic, commit]);
  if (error) return <Banner status="error" title="Can't read the commit" description={error} />;
  if (!diff) return null;
  return <DiffFiles diff={diff} label={commit} />;
}
