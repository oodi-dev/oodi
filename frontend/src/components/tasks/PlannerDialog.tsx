import { useRef, useState } from 'react';
import type { EpicView } from '../../generated/protocol';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { Checkbox } from '../../ui/Checkbox';
import { Dialog, DialogBody, DialogFooter, useFramed } from '../../ui/Dialog';
import { InfoTip } from '../../ui/InfoTip';
import { Text } from '../../ui/Text';
import { useDefaultPlannerAgent, type EpicActions } from './epicActions';
import { SubmitHint, submitKey } from './newForm';
import { AgentFields, RepoField, useAgentModels } from './NewTaskDialog';

export const PLANNER_TIP =
  'An agent in a workspace of the primary repository that splits the goal into tasks, keeps the docs current, and hears when the tasks finish. It runs as [epics] interface and agent say.';

export const PLANNER_STARTS_TIP =
  'Lets the planner start tasks, add reviews, switch providers on usage holds and request another resolution when a task in this epic needs help with conflicts. Leave off to keep new tasks as drafts for you to start.';

export function plannerStartLabels({ state, ws }: EpicActions['planner']) {
  const label = state === 'none' ? 'Start planner' : state === 'failed' ? 'Retry setup' : 'Start new agent';
  const tip =
    state === 'none'
      ? undefined
      : state === 'failed'
        ? `Sets up W${ws?.id} again, with a new planner.`
        : `Starts a new planner agent in W${ws?.id}.`;
  return { label, tip };
}

function revealPlannerError(banner: HTMLDivElement | null) {
  banner?.scrollIntoView({ block: 'nearest' });
}

export function PlannerDialog({ epic, actions }: { epic: EpicView; actions: EpicActions }) {
  const { label, tip } = plannerStartLabels(actions.planner);
  const { needsRepo, closePlannerDialog: close } = actions;
  const [repo, setRepo] = useState('');
  const [starts, setStarts] = useState(epic.planner_starts);
  const [selection, setSelection] = useState(epic.planner_agent);
  const fallback = useDefaultPlannerAgent();
  const agent = selection ?? fallback;
  const models = useAgentModels(true, [agent.cli]);
  const [error, setError] = useState<string | null>(null);
  const fields = useRef<HTMLDivElement>(null);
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
  return (
    <Dialog
      open
      title={label}
      fullscreen
      flush
      closedBy="closerequest"
      onClose={close}
      onKeyDownCapture={submitKey(submit)}
    >
      <DialogBody ref={fields} className="grid grid-cols-1 content-start gap-3 pt-2.5 phone:gap-6">
        {tip && (
          <div className="flex items-center gap-1 pointer-coarse:min-h-11">
            <Text variant="label">Workspace W{actions.planner.ws?.id}</Text>
            <InfoTip label="About the workspace">{tip}</InfoTip>
          </div>
        )}
        {needsRepo && (
          <RepoField
            autoFocus
            value={repo}
            onChange={setRepo}
            label="Primary repository"
            tip="Where the planner works: a new workspace there. It becomes the epic's primary repository."
          />
        )}
        <AgentFields
          autoFocus={!needsRepo}
          label="Planner"
          agent={agent}
          models={models[agent.cli]}
          onChange={setSelection}
        />
        <Checkbox label="Planner may start tasks" tip={PLANNER_STARTS_TIP} checked={starts} onChange={setStarts} />
        {error && (
          <Banner ref={revealPlannerError} role="alert" status="error" title="Can't start the planner">
            {error}
          </Banner>
        )}
      </DialogBody>
      <DialogFooter data-form-footer>
        <PlannerCancel label={label} onClick={close} />
        <Button
          variant="primary"
          disabled={missing || actions.isBusy('close')}
          loading={actions.isBusy('start_planner')}
          onClick={() => void submit()}
        >
          {label}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** A phone's bar has Back. */
function PlannerCancel({ label, onClick }: { label: string; onClick: () => void }) {
  if (useFramed()) return null;
  return (
    <>
      <SubmitHint label={label.toLowerCase()} />
      <Button className="ml-auto" onClick={onClick}>
        Cancel
      </Button>
    </>
  );
}
