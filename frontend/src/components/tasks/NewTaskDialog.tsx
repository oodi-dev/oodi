import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { STAGE_ICONS } from './stageIcons';
import { DependencyPicker } from './DependencyPicker';
import {
  PresetConflict,
  revealError,
  SubmitHint,
  submitKey,
  useFailureNotice,
  useKeptForm,
  type NewFormProps,
} from './newForm';
import { useLateAnswer } from '../../hooks/useLateAnswer';
import { useTaskDetails } from './useTaskDetails';
import { useLevel } from '../../hooks/useLevel';
import type {
  Permissions,
  AgentCli,
  AgentModels,
  AgentSpec,
  Dependency,
  Fixer,
  ProfileTaskSpec,
  AcceptMode,
  MergeMode,
  PlanReview,
  PlanStage,
  ReviewStage,
  Reviser,
  TaskView,
  Task,
  TaskProfile,
  TaskRequest,
  TaskSpec,
  Workspace,
} from '../../generated/protocol';
import { cliLabel, TASK_AGENTS } from '../../lib/agents';
import { taskPreset, taskRules, type TaskPreset } from '../../lib/keptForm';
import type { NewRequest } from '../../lib/newItem';
import { NARROW_QUERY } from '../../lib/touch';
import { ownerTask, workspaceAction } from '../../lib/workspaces';
import type { ControlRequest } from '../../protocol/messages';
import { isUnanswered } from '../../lib/connectionState';
import { useStore } from '../../state/store';
import { Banner } from '../../ui/Banner';
import { Button, IconButton } from '../../ui/Button';
import { Checkbox } from '../../ui/Checkbox';
import { Dialog, DialogBody, DialogFooter, useFramed } from '../../ui/Dialog';
import { TextArea, TextInput } from '../../ui/Field';
import { FormSection, type FormSectionProps } from '../../ui/FormSection';
import { isComposing } from '../../ui/keys';
import { Popover } from '../../ui/Popover';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Selector } from '../../ui/Selector';
import { Text } from '../../ui/Text';
import { useMediaQuery } from '../../ui/useMediaQuery';
import {
  taskRef,
  EFFORTS,
  MAX_STAGES,
  ACCEPT_OPTIONS,
  ACCEPT_TIP,
  MERGE_OPTIONS,
  MERGE_TIP,
  PERMISSIONS_TIP,
  PERMISSION_OPTIONS,
  STAGE_COLORS,
  applyProfile,
  defaultAgent,
  draftSpec,
  emptySpec,
  isProfileRequest,
  profileOf,
  settingsKey,
  type TaskStage,
} from '../../lib/tasks';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  request: ControlRequest;
  /** A draft to amend and start, instead of a new task. */
  draft?: TaskView | null;
  /** Asks to delete the draft. */
  onDelete?: () => void;
  /** A standalone workspace to make a task of, instead of a new task. */
  promote?: Workspace | null;
  /** The task the workspace became. */
  onPromoted?: (task: number) => void;
  /** The epic a new task joins unless changed, such as the epic page's. */
  epic?: number | null;
  /** The report the new task depends on. */
  fromReport?: NewRequest['fromReport'];
}

/** A profile the form took its settings from, which the request names while they're unchanged. */
interface ProfileLink {
  settings: string;
  /** The approval mode shown when linked, which the request's own `permissions` keeps. */
  permissions: Permissions | null;
  /** Keep the overrides while the displayed repository and base are unchanged. */
  request: Pick<ProfileTaskSpec, 'profile' | 'repo' | 'fallback_repo' | 'base' | 'permissions'>;
  repo: string;
  base: string;
}

// The last submitted agents, stages, questions, merge mode, and repository, per browser.
const DEFAULTS_KEY = 'oodi-task-defaults';
const DEFAULT_EFFORT = '';
const DEFAULT_MODEL = '';
// Longer menus get a search field.
const SEARCH_FROM = 9;

async function fetchModels(cli: AgentCli): Promise<AgentModels> {
  try {
    const response = await fetch(`/api/agent-models/${cli}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return (await response.json()) as AgentModels;
  } catch (error) {
    return { models: [], default: null, error: error instanceof Error ? error.message : String(error) };
  }
}

const isAgent = (value: unknown): value is AgentSpec =>
  !!value && typeof value === 'object' && TASK_AGENTS.some((c) => c.value === (value as AgentSpec).cli);

function savedPlan(value: unknown): PlanStage | null {
  if (!value || typeof value !== 'object') return null;
  const { planner, review } = value as PlanStage;
  if (!isAgent(planner)) return null;
  const reviewer = review && isAgent(review.reviewer) ? review.reviewer : null;
  return {
    planner,
    review: reviewer && { reviewer, reviser: review?.reviser === 'planner' ? 'planner' : 'reviewer' },
  };
}

function loadDefaults(): TaskSpec {
  const spec = emptySpec();
  try {
    const saved = JSON.parse(localStorage.getItem(DEFAULTS_KEY) ?? 'null');
    if (saved && typeof saved === 'object') {
      const plan = savedPlan(saved.plan);
      return {
        ...spec,
        repo: typeof saved.repo === 'string' ? saved.repo : spec.repo,
        plan,
        // Only a planner implements without an agent of its own.
        implementer: isAgent(saved.implementer) ? saved.implementer : plan ? null : spec.implementer,
        stages: Array.isArray(saved.stages) ? saved.stages : spec.stages,
        outcome: {
          type: 'pull_request',
          merge: MERGE_OPTIONS.find((o) => o.value === saved.outcome?.merge)?.value ?? 'manual',
        },
        planner_questions: saved.planner_questions === 'decide' ? 'decide' : 'ask',
        implementer_questions: saved.implementer_questions === 'decide' ? 'decide' : 'ask',
        reviewer_questions: saved.reviewer_questions === 'ask' ? 'ask' : 'decide',
        interface: saved.interface === 'tui' || saved.interface === 'chat' ? saved.interface : null,
      };
    }
  } catch {
    // Use the built-in defaults.
  }
  return spec;
}

function saveDefaults(spec: TaskSpec, merge: MergeMode) {
  try {
    const { repo, plan, implementer, stages, planner_questions, implementer_questions, reviewer_questions } = spec;
    localStorage.setItem(
      DEFAULTS_KEY,
      JSON.stringify({
        repo,
        plan,
        implementer,
        stages,
        outcome: { type: 'pull_request', merge },
        planner_questions,
        implementer_questions,
        reviewer_questions,
        interface: spec.interface,
      }),
    );
  } catch {
    // Storage full or disabled; nothing to keep.
  }
}

/** A line about what a profile sets up. */
function describeProfile(profile: TaskProfile): string {
  const implementer = profile.implementer ? cliLabel(profile.implementer.cli) : 'the planner';
  const parts = [
    ...(profile.plan ? [`${cliLabel(profile.plan.planner.cli)} plans`] : []),
    profile.outcome.type === 'report' ? `${implementer} researches a report` : `${implementer} implements`,
    profile.stages.length === 1 ? '1 review' : `${profile.stages.length} reviews`,
    ...(profile.outcome.type === 'pull_request' && profile.outcome.merge !== 'manual'
      ? [profile.outcome.merge === 'auto' ? 'merges itself' : 'merges itself without waiting for checks']
      : []),
    ...(profile.outcome.type === 'report' && profile.outcome.accept === 'auto' ? ['accepted automatically'] : []),
  ];
  const repo = profile.repo?.split(/[\\/]/).filter(Boolean).pop();
  return [...(repo ? [repo] : []), parts.join(', ')].join(' · ');
}

/** Saves the form's settings under a name. */
function SaveProfileButton({
  spec,
  initialName,
  request,
  onSaved,
}: {
  spec: TaskSpec;
  /** The profile last applied, offered to replace. */
  initialName: string;
  request: ControlRequest;
  onSaved: (name: string) => void;
}) {
  const profiles = useStore((s) => s.taskProfiles);
  const [isOpen, setIsOpen] = useState(false);
  const [name, setName] = useState('');
  const [withRepo, setWithRepo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useLateAnswer(isOpen);
  const replaces = profiles.some((p) => p.name === name.trim());

  const open = (value: boolean) => {
    if (value) {
      const current = profiles.find((p) => p.name === initialName);
      setName(initialName);
      setWithRepo(!!(current?.repo || current?.base));
      setError(null);
    }
    setIsOpen(value);
  };
  const save = async () => {
    if (!name.trim() || saving) return;
    const late = sending(`save the task profile ${name.trim()}`);
    setError(null);
    setSaving(true);
    const failure = await request(
      { type: 'save_task_profile', profile: profileOf(name, spec, withRepo) },
      { inlineError: true },
    );
    setSaving(false);
    const closed = late(failure);
    if (failure) {
      if (!closed) setError(failure);
      return;
    }
    useStore.getState().showToast(`Task profile saved: ${name.trim()}`, 'success');
    // Closed, the form may have another profile by now.
    if (closed) return;
    onSaved(name.trim());
    setIsOpen(false);
  };

  return (
    <Popover
      label="Save as profile"
      side="top"
      align="start"
      className="w-85"
      open={isOpen}
      onOpenChange={open}
      trigger={<Button variant="ghost">Save as profile</Button>}
    >
      {/* Its Enter saves the profile, not the task. */}
      <div className="flex flex-col gap-3" data-own-submit>
        <TextInput
          label="Profile name"
          required
          autoFocus
          tip="New tasks can start from it: pick it here, or name it with --profile, the API, or MCP. Saving under an existing name replaces that profile."
          value={name}
          onChange={(value) => {
            setName(value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isComposing(e.nativeEvent)) {
              e.preventDefault();
              void save();
            }
          }}
          placeholder="Thorough review"
        />
        <Checkbox
          label="Include repository and base branch"
          checked={withRepo}
          onChange={setWithRepo}
          disabled={!spec.repo.trim() && !spec.base?.trim()}
        />
        {error && (
          <Banner ref={revealError} role="alert" status="error" title="Can't save the profile">
            {error}
          </Banner>
        )}
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={() => setIsOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" disabled={!name.trim()} loading={saving} onClick={() => void save()}>
            {replaces ? 'Replace' : 'Save'}
          </Button>
        </div>
      </div>
    </Popover>
  );
}

/** An agent of an earlier step offered for this one, which then runs in its session. */
interface SameAgent {
  value: string;
  label: string;
  /** Why model and effort are fixed. */
  message: string;
  isSelected: boolean;
  onSelect: () => void;
}

export function AgentFields({
  autoFocus,
  label,
  agent,
  same,
  models,
  onChange,
}: {
  autoFocus?: boolean;
  label: string;
  agent: AgentSpec;
  same?: SameAgent;
  /** Undefined while loading. */
  models: AgentModels | undefined;
  onChange: (a: AgentSpec) => void;
}) {
  const isSame = !!same?.isSelected;
  const list = models?.models ?? [];
  const modelOf = (id: string | null) => (id ? list.find((m) => m.id === id) : (models?.default ?? undefined));
  // Unlisted efforts fall back to the CLI's.
  const effortsOf = (id: string | null) => modelOf(id)?.efforts ?? EFFORTS[agent.cli];
  const efforts = effortsOf(agent.model);
  const modelOptions = [
    { value: DEFAULT_MODEL, label: models?.default ? `Default (${models.default.label})` : 'Default' },
    ...list.map((m) => ({ value: m.id, label: m.label, description: m.description ?? undefined })),
    // A saved model the CLI no longer lists, or before the list loads.
    ...(agent.model && !list.some((m) => m.id === agent.model) ? [{ value: agent.model, label: agent.model }] : []),
  ];
  return (
    <div className="flex flex-wrap items-start gap-x-2 gap-y-3 phone:gap-y-6 max-md:grow">
      <Selector
        autoFocus={autoFocus}
        label={`${label} agent`}
        className="w-45 max-md:grow"
        options={[
          ...TASK_AGENTS.map(({ value, label }) => ({ value: value as string, label })),
          ...(same ? [{ value: same.value, label: same.label }] : []),
        ]}
        value={isSame && same ? same.value : agent.cli}
        onChange={(value) => {
          if (same && value === same.value) {
            same.onSelect();
            return;
          }
          const cli = value as AgentCli;
          // Models and effort names differ between CLIs.
          const effort = !isSame && agent.effort && EFFORTS[cli].includes(agent.effort) ? agent.effort : null;
          onChange({ cli, model: null, effort });
        }}
      />
      <Selector
        label="Model"
        className="w-50 max-md:grow"
        disabled={isSame}
        disabledReason={same?.message}
        options={modelOptions}
        search={modelOptions.length >= SEARCH_FROM}
        loading={models === undefined}
        warning={models?.error && `Couldn't list models: ${models.error}`}
        value={agent.model ?? DEFAULT_MODEL}
        onChange={(value) => {
          const model = value || null;
          const effort = agent.effort && effortsOf(model).includes(agent.effort) ? agent.effort : null;
          onChange({ ...agent, model, effort });
        }}
      />
      <Selector
        label="Effort"
        tip={
          agent.cli === 'copilot' && !agent.model
            ? 'Choose a model to see which reasoning efforts it supports.'
            : undefined
        }
        className="w-35 max-md:grow"
        disabled={
          isSame || (!agent.effort && (agent.cli === 'opencode' || (agent.cli === 'copilot' && !efforts.length)))
        }
        disabledReason={
          isSame
            ? same?.message
            : agent.cli === 'copilot'
              ? 'Choose a Copilot model that lists reasoning efforts.'
              : 'OpenCode offers effort choices in a running chat only.'
        }
        options={[
          { value: DEFAULT_EFFORT, label: 'Default' },
          ...efforts.map((value) => ({ value, label: value })),
          ...(agent.effort && !efforts.includes(agent.effort) ? [{ value: agent.effort, label: agent.effort }] : []),
        ]}
        value={agent.effort ?? DEFAULT_EFFORT}
        onChange={(value) => onChange({ ...agent, effort: value || null })}
      />
    </div>
  );
}

/** One review stage's reviewer and who fixes what it finds. */
export function StageFields({
  index,
  stage,
  report,
  implementer,
  models,
  onChange,
  onRemove,
}: {
  /** From 0. */
  index: number;
  stage: ReviewStage;
  report: boolean;
  /** Shown when the implementer reviews. */
  implementer: AgentSpec;
  models: Partial<Record<AgentCli, AgentModels>>;
  onChange: (change: { reviewer?: AgentSpec | null; fixer?: Fixer }) => void;
  /** In a list of stages, which numbers them. */
  onRemove?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-start gap-x-2 gap-y-3 phone:gap-y-6">
      {onRemove && (
        <Text variant="supporting" tabular className="max-md:hidden">
          {index + 1}.
        </Text>
      )}
      <AgentFields
        label={`Stage ${index + 1} reviewer`}
        agent={stage.reviewer ?? implementer}
        same={{
          value: 'implementer',
          label: report ? 'Researcher' : 'Implementer',
          message: report ? "The researcher's" : "The implementer's",
          isSelected: !stage.reviewer,
          onSelect: () => onChange({ reviewer: null }),
        }}
        models={models[(stage.reviewer ?? implementer).cli]}
        onChange={(reviewer) => onChange({ reviewer })}
      />
      <div className="flex items-end gap-2 max-md:grow">
        <Selector
          label={report ? 'Revisions' : 'Fixes'}
          tip={
            report
              ? 'The reviewer can revise the report directly or send findings to the researcher for revision.'
              : undefined
          }
          className="w-47.5 max-md:grow"
          options={[
            { value: 'reviewer', label: report ? 'Reviewer revises' : 'Reviewer fixes' },
            { value: 'implementer', label: report ? 'Researcher revises' : 'Implementer fixes' },
          ]}
          disabled={!stage.reviewer}
          disabledReason={
            report ? 'The researcher revises its own report' : 'The implementer fixes what it finds in its own work'
          }
          // The stage's own choice comes back with another reviewer.
          value={stage.reviewer ? stage.fixer : 'implementer'}
          onChange={(fixer) => onChange({ fixer: fixer as Fixer })}
        />
        {onRemove && (
          <IconButton
            label={`Remove stage ${index + 1}`}
            icon={<X />}
            className="pointer-coarse:min-h-11 phone:min-w-11"
            onClick={onRemove}
          />
        )}
      </div>
    </div>
  );
}

const REPO_TIP = 'A directory in a Git repository, or a URL to clone into the clone directory ([tasks] clone-dir).';

/** A repository's directory or URL, with a menu of the repositories panes are in. */
export function RepoField({
  autoFocus,
  value,
  onChange,
  label = 'Repository',
  tip = REPO_TIP,
  required = true,
}: {
  autoFocus?: boolean;
  value: string;
  onChange: (repo: string) => void;
  label?: string;
  tip?: string;
  required?: boolean;
}) {
  const allSessions = useStore((s) => s.allSessions);
  const isNarrow = useMediaQuery(NARROW_QUERY);
  // Main worktrees of panes' repos, for picking one quickly.
  const knownRepos = useMemo(() => {
    const roots = new Set<string>();
    for (const session of allSessions)
      for (const window of session.windows)
        for (const pane of window.panes) if (pane.git?.main_worktree) roots.add(pane.git.worktree_root);
    return [...roots].sort();
  }, [allSessions]);
  return (
    <div className="flex flex-wrap items-end gap-x-2 gap-y-3 phone:gap-y-6">
      <TextInput
        autoFocus={autoFocus}
        label={label}
        required={required}
        optional={!required}
        tip={tip}
        value={value}
        onChange={onChange}
        placeholder={isNarrow ? '~/src/project or a Git URL' : '~/src/project or https://github.com/owner/project'}
        // On narrow screens the selector wraps below.
        className="flex-1 max-md:basis-full"
        mono
      />
      {knownRepos.length > 0 && (
        <Selector
          label="Known repositories"
          hideLabel
          variant="button"
          placeholder="Open repositories"
          search
          options={knownRepos.map((root) => ({
            value: root,
            label: root.split(/[\\/]/).pop() || root,
            description: root,
          }))}
          value={knownRepos.includes(value) ? value : undefined}
          onChange={onChange}
        />
      )}
    </div>
  );
}

const NO_EPIC = 'none';

/** The epic a task belongs to, if any: open epics, and the one it's in. */
function EpicField({ value, onChange }: { value: number | null; onChange: (epic: number | null) => void }) {
  const epics = useStore((s) => s.epics);
  const options = epics.filter((e) => e.state === 'open' || e.id === value);
  // A kept form's epic can go meanwhile; it stays listed, to move the task out of it.
  const gone = value !== null && !options.some((e) => e.id === value);
  if (!options.length && !gone) return null;
  return (
    <Selector
      label="Epic"
      optional
      tip="An epic groups tasks toward one outcome. Its agents get the epic's docs in every prompt, and may edit them."
      className="w-90 max-w-full max-md:w-full"
      search={options.length >= SEARCH_FROM}
      options={[
        { value: NO_EPIC, label: 'None' },
        ...(gone ? [{ value: String(value), label: `E${value} (deleted)` }] : []),
        ...[...options].sort((a, b) => b.id - a.id).map((e) => ({ value: String(e.id), label: `E${e.id} ${e.title}` })),
      ]}
      value={value == null ? NO_EPIC : String(value)}
      onChange={(next) => onChange(next === NO_EPIC ? null : Number(next))}
    />
  );
}

/** Each listed CLI's models, asked for once while `isOpen`. */
export function useAgentModels(isOpen: boolean, clis: AgentCli[]) {
  const [models, setModels] = useState<Partial<Record<AgentCli, AgentModels>>>({});
  const requested = useRef(new Set<AgentCli>());
  const key = [...new Set(clis)].sort().join(' ');
  useEffect(() => {
    if (!isOpen) {
      requested.current.clear();
      return;
    }
    for (const cli of key.split(' ') as AgentCli[]) {
      if (requested.current.has(cli)) continue;
      requested.current.add(cli);
      // The last list stays shown meanwhile.
      void fetchModels(cli).then((list) => setModels((prev) => ({ ...prev, [cli]: list })));
    }
  }, [isOpen, key]);
  return models;
}

/** One part of the task, marked in its color. */
function StageSection({ stage, ...props }: { stage: TaskStage } & Omit<FormSectionProps, 'hue' | 'icon'>) {
  const Icon = STAGE_ICONS[stage];
  return <FormSection hue={STAGE_COLORS[stage]} icon={<Icon />} data-task-form-stage={stage} {...props} />;
}

const QUESTION_OPTIONS = [
  { value: 'ask', label: 'Ask me' },
  { value: 'decide', label: 'Decide itself' },
] as const;

/** The agent in a workspace that may take a promoted task's first step, as the server picks it. */
function useWorkspaceAgent(ws: Workspace | null | undefined): { cli: AgentCli; borrowable: boolean } | null {
  const allSessions = useStore((s) => s.allSessions);
  if (!ws) return null;
  const panes = allSessions.flatMap((s) => s.windows).flatMap((w) => w.panes);
  for (const id of [ws.agent?.pane_id, ws.shell_pane]) {
    const status = panes.find((p) => p.id === id)?.agent_status;
    const cli = TASK_AGENTS.find((c) => c.value === status?.agent)?.value;
    // Only chats that switch approval modes: see `agrees` in promote.rs.
    if (cli) return { cli, borrowable: status?.source === 'chat' && (cli === 'claude' || cli === 'codex') };
  }
  return null;
}

/** A draft to amend and start, or a workspace to make a task of, in a dialog of its own. */
export function NewTaskDialog(props: Props) {
  const { isOpen, onClose, draft, promote } = props;
  const { data, notice } = useTaskDetails(isOpen ? draft : undefined, { snapshot: true });
  const [busy, setBusy] = useState(false);
  const close = () => {
    if (!busy) onClose();
  };
  useLevel('task-form', close, isOpen);
  return (
    <Dialog
      open={isOpen}
      onClose={close}
      closedBy="closerequest"
      size="L"
      flush
      title={draft ? `Draft ${taskRef(draft.id)}` : promote ? `Make W${promote.id} a task` : 'New task'}
    >
      {notice ? (
        <div className="p-4">{notice}</div>
      ) : (
        <NewTaskForm {...props} draft={data} onClose={close} onDone={onClose} isActive onBusyChange={setBusy} />
      )}
    </Dialog>
  );
}

interface FormValues {
  spec: TaskSpec;
  /** The profile last applied or saved. */
  profileName: string;
  link: ProfileLink | null;
  /** The tasks it waits for. */
  dependencies: Dependency[];
  /** The epic it joins. */
  epic: number | null;
}

const RULES = taskRules<FormValues>();

/** Asks where an unfinished task goes, when it reopens from another epic or a report. */
function TaskConflict({
  values,
  wanted,
  last,
  onChoose,
}: {
  values: FormValues;
  wanted: TaskPreset;
  /** The report it was started from, whose dependency the wanted one replaces. */
  last: number | undefined;
  onChoose: (use: boolean) => void;
}) {
  const inEpic = (epic: number | null) => (epic === null ? 'no epic' : `E${epic}`);
  if (wanted.fromReport) {
    const { id, repo, base } = wanted.fromReport;
    const instead = last !== undefined && last !== id && values.dependencies.some((d) => d.task === last);
    return (
      <PresetConflict
        title={`Use report ${taskRef(id)} for this task?`}
        description={`You have an unfinished task. Using the report sets its repository to ${repo}, its base branch to ${base ?? "the remote's default"}, and its epic to ${wanted.epic === null ? 'none' : inEpic(wanted.epic)}, and makes it wait for ${taskRef(id)}${instead ? ` instead of ${taskRef(last)}` : ''}. Everything else you entered stays.`}
        keep="Keep as is"
        use={`Use ${taskRef(id)}`}
        onChoose={onChoose}
      />
    );
  }
  return (
    <PresetConflict
      title="Which epic is this task for?"
      description={`You opened New task from ${inEpic(wanted.epic)}. Your unfinished task has ${values.epic === null ? '' : 'epic '}${inEpic(values.epic)}. Everything else you entered stays.`}
      keep={values.epic === null ? 'Keep no epic' : `Keep ${inEpic(values.epic)}`}
      use={`Move to ${inEpic(wanted.epic)}`}
      onChoose={onChoose}
    />
  );
}

/** A task to queue: what to do, where, and which agents plan, implement, and review it. */
export function NewTaskForm({
  onClose,
  onBusyChange,
  request,
  draft,
  onDelete,
  promote,
  onPromoted,
  epic: presetEpic = null,
  fromReport,
  onDone,
  ...opened
}: Omit<Props, 'onClose' | 'draft'> &
  NewFormProps & {
    draft?: Task | null;
    /** Cancel, for a draft or workspace. */
    onClose?: () => void;
    /** Called once the task is created, saved, started, or promoted, which closes the form. */
    onDone: () => void;
  }) {
  const { isOpen, isActive, onDiscard } = opened;
  const [submitting, setSubmitting] = useState<'start' | 'draft' | null>(null);
  const [error, setError] = useState<{ title: string; description: string } | null>(null);
  const { isCurrent, notify } = useFailureNotice('task', opened);
  const savedProfiles = useStore((s) => s.taskProfiles);
  const profiles = useMemo(
    () => (promote ? savedProfiles.filter((p) => p.outcome.type === 'pull_request') : savedProfiles),
    [promote, savedProfiles],
  );
  /** What it starts from: a draft, a workspace, or the last submitted settings and the preset. */
  const startValues = (): FormValues => {
    const defaults = loadDefaults();
    const plain = { profileName: '', link: null, dependencies: [], epic: null };
    if (draft) {
      // Opened when the draft was, not as it changes.
      const spec = draftSpec(draft, profiles);
      const linked = draft.request && isProfileRequest(draft.request) ? draft.request : null;
      return {
        spec,
        epic: draft.epic,
        dependencies: draft.dependencies,
        profileName: linked?.profile.trim() ?? '',
        link: linked && {
          settings: settingsKey(spec),
          permissions: spec.permissions,
          request: linked,
          repo: spec.repo,
          base: spec.base ?? '',
        },
      };
    }
    if (promote) {
      // Its agent, if it has one, so the first step can go to it.
      const agent: AgentSpec | null = promote.agent
        ? { cli: promote.agent.cli, model: promote.agent.model, effort: promote.agent.effort }
        : null;
      return {
        ...plain,
        spec: {
          ...defaults,
          title: promote.title,
          body: promote.agent?.prompt?.trim() ?? '',
          repo: promote.repo_root ?? promote.repo,
          base: null,
          ...(agent && defaults.plan ? { plan: { ...defaults.plan, planner: agent } } : {}),
          ...(agent && !defaults.plan ? { implementer: agent } : {}),
        },
      };
    }
    const values = { ...plain, spec: defaults, epic: presetEpic };
    return preset ? RULES.apply(values, preset, null) : values;
  };
  const preset = draft || promote ? null : taskPreset({ epic: presetEpic, fromReport });
  const {
    values,
    baseline,
    source,
    pending,
    unfinished,
    rootRef,
    focusFirst,
    edit,
    update: set,
    choose,
    discard,
    done,
  } = useKeptForm({
    ...opened,
    held: submitting !== null || error !== null,
    preset,
    defaults: startValues,
    rules: RULES,
  });
  const { spec, profileName, link, dependencies, epic } = values;
  const report = spec.outcome.type === 'report';
  const tasks = useStore((s) => s.tasks);
  const liveDraft = draft && tasks.find((task) => task.id === draft.id);
  // A closed epic keeps its drafts parked: edited, not started.
  const parkedIn = useStore((s) =>
    liveDraft?.epic != null && s.epics.some((e) => e.id === liveDraft.epic && e.state === 'closed')
      ? liveDraft.epic
      : null,
  );
  const addStageRef = useRef<HTMLButtonElement>(null);
  const defaultInterface = useStore((s) => s.config?.task_interface ?? 'chat');
  const defaultPermissions = useStore((s) => s.config?.task_permissions ?? 'auto');
  const workspaceAgent = useWorkspaceAgent(promote);

  // The planner's agent when it implements.
  const implementer = spec.implementer ?? spec.plan?.planner ?? defaultAgent();
  // Each CLI's models, asked for once per opening.
  const agents = [
    implementer.cli,
    ...(spec.plan ? [spec.plan.planner.cli] : []),
    ...(spec.plan?.review ? [spec.plan.review.reviewer.cli] : []),
    ...spec.stages.map((stage) => (stage.reviewer ?? implementer).cli),
  ];
  const models = useAgentModels(isOpen && isActive, agents);

  // Turned off and on again, planning and its review come back as they were, as do merging and acceptance.
  const lastPlan = useRef<PlanStage>({ planner: defaultAgent(), review: null });
  const lastReview = useRef<PlanReview>({ reviewer: defaultAgent('codex'), reviser: 'reviewer' });
  const lastMerge = useRef<MergeMode>('manual');
  const lastAccept = useRef<AcceptMode>('manual');
  // Before the next effect, which has the form's own.
  useLayoutEffect(() => {
    lastPlan.current = { planner: defaultAgent(), review: null };
    lastReview.current = { reviewer: defaultAgent('codex'), reviser: 'reviewer' };
    const { outcome } = loadDefaults();
    lastMerge.current = outcome.type === 'pull_request' ? outcome.merge : 'manual';
    lastAccept.current = 'manual';
    setError(null);
  }, [baseline]);
  useLayoutEffect(() => {
    if (spec.outcome.type === 'pull_request') lastMerge.current = spec.outcome.merge;
    else lastAccept.current = spec.outcome.accept;
  }, [spec.outcome]);
  useEffect(() => {
    if (!submitting) return;
    onBusyChange?.(true);
    // A successful save can unmount the form before it renders idle.
    return () => onBusyChange?.(false);
  }, [submitting, onBusyChange]);

  const update = (change: Partial<TaskSpec>) => edit((prev) => ({ ...prev, spec: { ...prev.spec, ...change } }));
  const canSubmit = !submitting && pending === null && spec.title.trim() !== '' && spec.repo.trim() !== '';
  // The profile's settings, unchanged: the request names it, so a draft takes its settings when started.
  const linked =
    link && link.request.profile.trim() === profileName && link.settings === settingsKey(spec) ? link : null;
  const missingProfile = linked && !profiles.some((p) => p.name === profileName);

  /** The form as a request: the profile's name while its settings are unchanged, else the settings. */
  const requestOf = (task: TaskSpec): TaskRequest => {
    if (!linked) return task;
    const base = task.base ?? '';
    const sameRepo = task.repo.trim() === linked.repo.trim();
    const sameBase = base.trim() === linked.base.trim();
    return {
      title: task.title,
      body: task.body,
      profile: linked.request.profile,
      repo: sameRepo ? linked.request.repo : task.repo,
      fallback_repo: sameRepo ? linked.request.fallback_repo : null,
      // Empty: the remote's default, not the profile's.
      base: sameBase ? linked.request.base : base,
      // A mode changed here overrides the profile's, and keeps the link.
      permissions: task.permissions === linked.permissions ? linked.request.permissions : task.permissions,
    };
  };

  const submit = async (mode: 'start' | 'draft') => {
    if (pending !== null) focusFirst();
    if (!canSubmit || (mode === 'start' && parkedIn != null)) return;
    setSubmitting(mode);
    setError(null);
    const task = { ...spec, base: spec.base?.trim() || null };
    if (promote) {
      const result = await workspaceAction(promote.id, { type: 'promote', task: requestOf(task) });
      setSubmitting(null);
      if (!result.ok) {
        setError({ title: `Can't make W${promote.id} a task`, description: result.error });
        return;
      }
      const id = result.workspace ? ownerTask(result.workspace) : null;
      useStore
        .getState()
        .showToast(`Task ${id != null ? `${taskRef(id)} ` : ''}queued: ${task.title.trim()}`, 'success');
      onDone();
      if (id != null) onPromoted?.(id);
      return;
    }
    const asked = requestOf(draft || mode === 'draft' ? spec : task);
    let failure: string | null = null;
    // Dependencies may have saved even if the draft update was refused.
    if (liveDraft && JSON.stringify(dependencies) !== JSON.stringify(liveDraft.dependencies))
      failure = await request({
        type: 'task_action',
        id: liveDraft.id,
        action: { type: 'set_dependencies', dependencies },
      });
    if (!failure && draft) {
      failure = await request({
        type: 'task_action',
        id: draft.id,
        // The epic changes with the rest, so a refusal changes nothing.
        action: {
          type: mode === 'start' ? 'start' : 'update_draft',
          request: asked,
          ...(epic !== liveDraft?.epic ? { epic } : {}),
        },
      });
    } else if (!failure) {
      failure = await request(
        {
          type: 'create_task',
          task: mode === 'draft' ? asked : task,
          draft: mode === 'draft',
          dependencies,
          epic,
        },
        { inlineError: true },
      );
      if (!isCurrent()) return;
    }
    setSubmitting(null);
    if (failure) {
      const title =
        draft && mode === 'start'
          ? "Can't start the draft"
          : mode === 'draft'
            ? "Can't save the draft"
            : "Can't create the task";
      setError({ title, description: failure });
      notify(
        mode === 'draft'
          ? { verb: 'save the draft', doing: 'saving the draft' }
          : { verb: 'create the task', doing: 'creating the task' },
        isUnanswered(failure),
      );
      return;
    }
    if (!draft) {
      saveDefaults(task, lastMerge.current);
      done(values);
    }
    const title = task.title.trim();
    useStore.getState().showToast(mode === 'draft' ? `Draft saved: ${title}` : `Task queued: ${title}`, 'success');
    onDone();
  };

  const setStage = (index: number, change: { reviewer?: AgentSpec | null; fixer?: Fixer }) =>
    update({ stages: spec.stages.map((stage, i) => (i === index ? { ...stage, ...change } : stage)) });

  const setPlan = (change: Partial<PlanStage>) => spec.plan && update({ plan: { ...spec.plan, ...change } });
  const togglePlan = (on: boolean) => {
    if (on) {
      update({ plan: lastPlan.current });
      return;
    }
    if (spec.plan) lastPlan.current = spec.plan;
    // Without a planner, the implementer keeps its agent.
    update({ plan: null, implementer });
  };
  const togglePlanReview = (on: boolean) => {
    if (!on && spec.plan?.review) lastReview.current = spec.plan.review;
    setPlan({ review: on ? lastReview.current : null });
  };
  const hasReviewers = !!spec.plan?.review || spec.stages.some((stage) => stage.reviewer);

  const pickProfile = (name: string) => {
    const profile = profiles.find((p) => p.name === name);
    if (!profile) return;
    const applied = applyProfile(spec, profile);
    set({
      spec: applied,
      profileName: name,
      link: {
        settings: settingsKey(applied),
        permissions: applied.permissions,
        request: {
          profile: name,
          repo: null,
          fallback_repo: spec.repo.trim() || null,
          base: applied.base === profile.base ? null : applied.base,
          permissions: null,
        },
        repo: applied.repo,
        base: applied.base ?? '',
      },
    });
  };
  const deleteProfile = async (name: string) => {
    const failure = await request({ type: 'delete_task_profile', name });
    if (failure) {
      useStore.getState().showToast(`Can't delete the profile: ${failure}`, 'error');
      return;
    }
    useStore.getState().showToast(`Task profile deleted: ${name}`, 'info');
  };
  const pickedProfile = profiles.some((p) => p.name === profileName) ? profileName : undefined;
  // What Mod+Enter does: the primary button's, else, in a closed epic, saving the draft.
  const keyMode = parkedIn != null ? 'draft' : 'start';
  const keyLabel = keyMode === 'draft' ? 'save draft' : draft ? 'start' : promote ? 'make task' : 'create task';
  const framed = useFramed();
  const saveProfile = (
    <SaveProfileButton
      spec={spec}
      initialName={profileName}
      request={request}
      onSaved={(profileName) => set({ profileName })}
    />
  );
  const deleteButton = draft && onDelete && (
    <Button variant="ghost" disabled={!!submitting} onClick={onDelete}>
      Delete
    </Button>
  );
  const discardButton = onDiscard && (
    <Button variant="ghost" disabled={!!submitting || !unfinished} onClick={() => onDiscard(discard)}>
      Discard
    </Button>
  );
  const saveDraft = (
    <Button
      tooltip={draft ? undefined : 'Saves the task without starting it, for you to review and start later.'}
      disabled={!canSubmit}
      loading={submitting === 'draft'}
      onClick={() => void submit('draft')}
    >
      {draft ? 'Save draft' : 'Save as draft'}
    </Button>
  );
  const start = (
    <Button
      variant="primary"
      tooltip={parkedIn != null ? `E${parkedIn} is closed: reopen it first` : undefined}
      disabled={!canSubmit || parkedIn != null}
      loading={submitting === 'start'}
      onClick={() => void submit('start')}
    >
      {draft ? 'Start' : promote ? 'Make task' : 'Create task'}
    </Button>
  );

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0 flex-1 flex-col"
      onKeyDownCapture={submitKey(() => submit(keyMode))}
    >
      <DialogBody className="flex flex-col gap-4 phone:gap-6">
        {pending !== null && (
          <TaskConflict values={values} wanted={pending} last={source?.fromReport?.id} onChoose={choose} />
        )}
        {profiles.length > 0 && (
          <div className="flex items-end gap-2">
            <Selector
              label="Profile"
              tip={
                linked
                  ? 'Fills in the saved agents, review stages, questions, and outcome. While you leave them as they are, a draft takes them from the profile when it starts, so changes to the profile meanwhile apply; once you change them, the draft keeps yours.'
                  : "Fills in the saved agents, review stages, questions, and outcome. A saved repository uses its saved base branch or the remote's default. You can edit the form after applying a profile."
              }
              className="w-90 max-w-full max-md:w-full"
              placeholder="Pick a saved profile"
              search={profiles.length >= SEARCH_FROM}
              options={profiles.map((p) => ({ value: p.name, label: p.name, description: describeProfile(p) }))}
              value={pickedProfile}
              onChange={pickProfile}
            />
            {pickedProfile && (
              <IconButton
                label={`Delete profile ${pickedProfile}`}
                icon={<Trash2 />}
                className="pointer-coarse:min-h-11"
                onClick={() => void deleteProfile(pickedProfile)}
              />
            )}
          </div>
        )}
        {missingProfile && (
          <div className="flex flex-wrap items-center gap-2">
            <Text color="secondary">Profile {profileName} was deleted.</Text>
            <Button onClick={() => set({ link: null, profileName: '' })}>Use current settings</Button>
          </div>
        )}
        <div data-first-field>
          <TextInput
            label="Title"
            required
            value={spec.title}
            onChange={(title) => update({ title })}
            placeholder={report ? 'Investigate the login timeout' : 'Fix the login timeout'}
          />
        </div>
        <TextArea
          label="Description"
          tip="Optional. What should be accomplished. The agents read it as written; without it, they get only the title."
          value={spec.body}
          onChange={(body) => update({ body })}
          rows={8}
        />
        {!promote && (
          <SegmentedControl
            label="Outcome"
            tip="A pull request delivers code changes. A report delivers Markdown for you to read and accept. Agents can experiment in the worktree without publishing changes."
            options={[
              { value: 'pull_request', label: 'Pull request' },
              { value: 'report', label: 'Report' },
            ]}
            value={spec.outcome.type}
            onChange={(type) =>
              update({
                outcome:
                  type === 'report'
                    ? { type: 'report', accept: lastAccept.current }
                    : { type: 'pull_request', merge: lastMerge.current },
              })
            }
          />
        )}
        {promote ? (
          <div className="flex flex-col gap-1" data-promote-place>
            <Text variant="supporting" as="p">
              {promote.detached
                ? `It works in W${promote.id}'s worktree, on the branch checked out there, which must be a branch by then. Reviews cover everything since the ref it started from.`
                : `It works in W${promote.id}'s worktree, on ${promote.branch ?? 'its branch'}, and its pull request goes to ${promote.base ?? 'its base'}. Reviews cover everything since the workspace started.`}
            </Text>
            <Text variant="supporting" as="p" data-promote-agent>
              {workspaceAgent?.borrowable && (spec.interface ?? defaultInterface) === 'chat'
                ? `W${promote.id}'s agent (${cliLabel(workspaceAgent.cli)}) takes the first step if it's idle, switched to the task's approval mode, keeping what it knows; otherwise a new agent does.`
                : workspaceAgent?.borrowable
                  ? `A new agent takes the first step: W${promote.id}'s agent is a chat, and this task's agents run in terminals.`
                  : workspaceAgent
                    ? `A new agent takes the first step: oodi can't set the approval mode of W${promote.id}'s agent (${cliLabel(workspaceAgent.cli)}), which stays as it is.`
                    : 'A new agent takes the first step.'}
            </Text>
          </div>
        ) : (
          <RepoField value={spec.repo} onChange={(repo) => update({ repo })} />
        )}
        <div className="flex flex-wrap items-start gap-x-2 gap-y-3 phone:gap-y-6">
          {(!promote || promote.detached) && (
            <TextInput
              label="Base branch"
              optional
              tip={
                promote
                  ? "Where its pull request goes. Reviews cover what was done since the ref the workspace was checked out from. Empty: the remote's default branch."
                  : report
                    ? "Where the research starts. Empty uses the remote's default branch."
                    : "Where the work starts and its pull request goes. Empty: the remote's default branch."
              }
              value={spec.base ?? ''}
              onChange={(base) => update({ base })}
              placeholder="The remote's default branch"
              className="w-80 max-w-full max-md:w-full"
            />
          )}
          <SegmentedControl
            label="Agents run as"
            tip="For every agent of the task. Chats run agents headless, shown as a chat over their pane. Unset, [tasks] interface decides."
            options={[
              { value: 'tui', label: 'Terminals' },
              { value: 'chat', label: 'Chats' },
            ]}
            value={spec.interface ?? defaultInterface}
            onChange={(value) => update({ interface: value })}
          />
          <Selector
            label="Approval mode"
            tip={`${PERMISSIONS_TIP} Unset, [tasks] permissions decides.`}
            className="w-47.5 max-md:grow"
            options={PERMISSION_OPTIONS}
            value={spec.permissions ?? defaultPermissions}
            onChange={(value) => update({ permissions: value as Permissions })}
          />
        </div>
        {!promote && <EpicField value={epic} onChange={(epic) => set({ epic })} />}
        {!promote && (
          <DependencyPicker
            value={dependencies}
            onChange={(dependencies) => set({ dependencies })}
            tasks={tasks}
            self={draft?.id ?? null}
            isInForm
          />
        )}
        {(spec.interface ?? defaultInterface) === 'tui' &&
          ['ask', 'auto'].includes(spec.permissions ?? defaultPermissions) &&
          agents.includes('copilot') && (
            <Banner status="info" title="Copilot uses its interactive approval settings">
              Ask and Auto both keep Copilot's configured default and saved permissions in terminals. For assisted
              review, choose Chats and Auto.
            </Banner>
          )}
        {(spec.permissions ?? defaultPermissions) === 'auto' && agents.includes('opencode') && (
          <Banner status="warning" title="OpenCode approves requests automatically">
            In Auto, OpenCode approves every request unless a rule explicitly denies it. Choose Ask to review edits and
            commands.
          </Banner>
        )}
        {(spec.permissions ?? defaultPermissions) === 'bypass' && (
          <Banner status="warning" title="Agents run without a sandbox">
            With Bypass, the task's agents never ask and run directly on this host, with your access to every file and
            command.
          </Banner>
        )}
        <StageSection
          stage="plan"
          title="Plan"
          tip={
            report
              ? 'A planner can outline the investigation for the researcher. A plan reviewer can revise the plan or send findings to the planner.'
              : 'Optional. A planner works out how to carry out the task, without changing files, and reports its plan, which the implementer follows. A plan reviewer can check it first: it revises the plan itself, or reports findings for the planner to revise it.'
          }
          actions={<Checkbox label="Plan first" checked={!!spec.plan} onChange={togglePlan} />}
        >
          {spec.plan && (
            <>
              <div className="flex flex-wrap items-start gap-x-2 gap-y-3 phone:gap-y-6">
                <AgentFields
                  label="Planner"
                  agent={spec.plan.planner}
                  models={models[spec.plan.planner.cli]}
                  onChange={(planner) => setPlan({ planner })}
                />
                <SegmentedControl
                  label="Planner's questions"
                  tip="Decide itself: it settles what's unclear and lists its decisions in the plan. Planning is where your answers help most."
                  options={QUESTION_OPTIONS}
                  value={spec.planner_questions}
                  onChange={(value) => update({ planner_questions: value })}
                />
              </div>
              <Checkbox label="Review the plan" checked={!!spec.plan.review} onChange={togglePlanReview} />
              {spec.plan.review && (
                <div className="flex flex-wrap items-start gap-x-2 gap-y-3 phone:gap-y-6">
                  <AgentFields
                    label="Plan reviewer"
                    agent={spec.plan.review.reviewer}
                    models={models[spec.plan.review.reviewer.cli]}
                    onChange={(reviewer) => spec.plan?.review && setPlan({ review: { ...spec.plan.review, reviewer } })}
                  />
                  <Selector
                    label="Revises"
                    className="w-47.5 max-md:grow"
                    options={[
                      { value: 'reviewer', label: 'Reviewer revises' },
                      { value: 'planner', label: 'Planner revises' },
                    ]}
                    value={spec.plan.review.reviser}
                    onChange={(reviser) =>
                      spec.plan?.review && setPlan({ review: { ...spec.plan.review, reviser: reviser as Reviser } })
                    }
                  />
                </div>
              )}
            </>
          )}
        </StageSection>
        <StageSection
          stage={report ? 'research' : 'implement'}
          title={report ? 'Research' : 'Implement'}
          tip={
            report
              ? 'The researcher investigates in the worktree and writes the complete Markdown report. Choose Planner to continue in the same session.'
              : "The implementer writes and commits the change in the task's worktree and names its branch. Its summary becomes the pull request's description. With a plan, it follows the plan; choose Planner to have the planner implement it in its own session."
          }
        >
          <div className="flex flex-wrap items-start gap-x-2 gap-y-3 phone:gap-y-6">
            <AgentFields
              label={report ? 'Researcher' : 'Implementer'}
              agent={implementer}
              same={
                spec.plan
                  ? {
                      value: 'planner',
                      label: 'Planner',
                      message: "The planner's",
                      isSelected: spec.implementer === null,
                      onSelect: () => update({ implementer: null }),
                    }
                  : undefined
              }
              models={models[implementer.cli]}
              onChange={(agent) => update({ implementer: agent })}
            />
            <SegmentedControl
              label={report ? "Researcher's questions" : "Implementer's questions"}
              tip={
                report
                  ? 'The researcher can decide open questions and explain its decisions in the report. Permission prompts still come to you.'
                  : "Decide itself: it settles what's unclear, lists its decisions in each step's summary (the implementation's becomes the pull request's description), and asks only when it can't go on without you. Permission prompts still come to you."
              }
              options={QUESTION_OPTIONS}
              value={spec.implementer_questions}
              onChange={(value) => update({ implementer_questions: value })}
            />
          </div>
        </StageSection>
        <StageSection
          stage="review"
          title="Review stages"
          tip={
            report
              ? 'Each reviewer reads the latest report and revises it or sends findings to the researcher. Without reviews the report goes straight to you for acceptance.'
              : 'Without reviews the implementation goes straight to a pull request. Stages run one at a time, each reviewing everything since the base branch. Reviewer fixes: it fixes what it finds. Implementer fixes: it reports findings, and the implementer fixes them. With the implementer as reviewer, its session is asked to review its own work and fix what it finds.'
          }
          actions={
            <Button
              ref={addStageRef}
              variant="ghost"
              size="sm"
              icon={<Plus />}
              disabled={spec.stages.length >= MAX_STAGES}
              onClick={() =>
                update({
                  stages: [
                    ...spec.stages,
                    spec.stages[spec.stages.length - 1] ?? { reviewer: defaultAgent('codex'), fixer: 'reviewer' },
                  ],
                })
              }
            >
              Add stage
            </Button>
          }
        >
          {spec.stages.length === 0 && (
            <Text variant="supporting" as="p">
              No review stages
            </Text>
          )}
          {spec.stages.map((stage, index) => (
            <StageFields
              key={index}
              index={index}
              stage={stage}
              report={report}
              implementer={implementer}
              models={models}
              onChange={(change) => setStage(index, change)}
              onRemove={() => {
                update({ stages: spec.stages.filter((_, i) => i !== index) });
                // Its remove button goes with it.
                requestAnimationFrame(() => addStageRef.current?.focus());
              }}
            />
          ))}
          {hasReviewers && (
            <SegmentedControl
              label="Reviewers' questions"
              tip={
                report
                  ? 'Reviewers can decide questions or include them in findings. A researcher reviewing its own report follows its own setting.'
                  : "For the plan reviewer and every review stage. Don't ask me: reviewers whose findings another agent fixes put questions in their findings, for it to settle; the others decide themselves. The implementer reviewing its own work follows its own setting."
              }
              options={[
                { value: 'ask', label: 'Ask me' },
                { value: 'decide', label: "Don't ask me" },
              ]}
              value={spec.reviewer_questions}
              onChange={(value) => update({ reviewer_questions: value })}
            />
          )}
        </StageSection>
        {spec.outcome.type === 'pull_request' && (
          <StageSection
            stage="merge"
            title="Merge"
            tip="oodi opens a draft pull request after the implementation and marks it ready after the last review. Merging uses [tasks] merge-method, squash by default. Afterward oodi removes the worktree, its window, and the branch."
          >
            <Selector
              label="Merging"
              tip={MERGE_TIP}
              className="w-80 max-w-full max-md:w-full"
              options={MERGE_OPTIONS}
              value={spec.outcome.merge}
              onChange={(merge) => update({ outcome: { type: 'pull_request', merge: merge as MergeMode } })}
            />
          </StageSection>
        )}
        {spec.outcome.type === 'report' && (
          <StageSection
            stage="report"
            title="Report"
            tip="The report is ready after the last step. Accepting it ends the task and removes the worktree, its window, and the branch."
          >
            <Selector
              label="Acceptance"
              tip={ACCEPT_TIP}
              className="w-80 max-w-full max-md:w-full"
              options={ACCEPT_OPTIONS}
              value={spec.outcome.accept}
              onChange={(accept) => update({ outcome: { type: 'report', accept: accept as AcceptMode } })}
            />
          </StageSection>
        )}
        {error && (
          <Banner role="alert" status="error" title={error.title}>
            {error.description}
          </Banner>
        )}
        {/* A phone's bar has room for Back and one action. */}
        {framed && (
          <div className="flex flex-wrap items-center gap-2 *:min-h-11">
            {!promote && saveDraft}
            {unfinished && discardButton}
            {deleteButton}
            {saveProfile}
          </div>
        )}
      </DialogBody>
      {framed ? (
        <DialogFooter>{start}</DialogFooter>
      ) : (
        <DialogFooter className="justify-between">
          {/* The button's text in line with the form. */}
          <div className="-ms-3 flex items-center gap-4">
            {saveProfile}
            <SubmitHint label={keyLabel} />
          </div>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            {deleteButton}
            {onClose && (
              <Button disabled={!!submitting} onClick={onClose}>
                Cancel
              </Button>
            )}
            {discardButton}
            {!promote && saveDraft}
            {start}
          </div>
        </DialogFooter>
      )}
    </div>
  );
}
