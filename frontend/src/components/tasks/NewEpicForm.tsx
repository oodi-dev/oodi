import { useEffect, useLayoutEffect, useState } from 'react';
import type { AgentSpec, EpicView, NewEpic } from '../../generated/protocol';
import { useStore } from '../../state/store';
import { useDefaultPlannerAgent } from './epicActions';
import { repoRules } from '../../lib/keptForm';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { Checkbox } from '../../ui/Checkbox';
import { DialogBody, DialogFooter, useFramed } from '../../ui/Dialog';
import { TextArea, TextInput } from '../../ui/Field';
import { AgentFields, RepoField, useAgentModels } from './NewTaskDialog';
import { PLANNER_STARTS_TIP, PLANNER_TIP } from './PlannerDialog';
import { RepoConflict, SubmitHint, submitKey, useFailureNotice, useKeptForm, type NewFormProps } from './newForm';

interface Props extends NewFormProps {
  /** The primary repository to start from, such as the active pane's. */
  repo: string;
  /** Called with the new epic's number; the dialog closes. */
  onCreated: (id: number) => void;
}

/** Resolves once the store lists epic `id`, or after 5 s. */
function listed(id: number): Promise<void> {
  const has = () => useStore.getState().epics.some((epic) => epic.id === id);
  if (has()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(done, 5000);
    const stop = useStore.subscribe(() => {
      if (has()) done();
    });
  });
}

interface Values {
  title: string;
  body: string;
  repo: string;
  planner: boolean;
  /** The planner's agent, once chosen. */
  selection: AgentSpec | null;
  plannerStarts: boolean;
}

const RULES = repoRules<Values>();

/** An epic: a goal, which becomes its index.md, an optional primary repository, and its planner there. */
export function NewEpicForm({ repo: initialRepo, onBusyChange, onCreated, ...opened }: Props) {
  const { isOpen, isActive, onDiscard } = opened;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { isCurrent, notify } = useFailureNotice('epic', opened);
  const { values, baseline, pending, unfinished, rootRef, focusFirst, update, choose, discard, done } = useKeptForm({
    ...opened,
    held: submitting || error !== null,
    preset: initialRepo || null,
    defaults: (): Values => ({
      title: '',
      body: '',
      repo: initialRepo,
      planner: false,
      selection: null,
      plannerStarts: false,
    }),
    rules: RULES,
  });
  const { title, body, repo, planner, selection, plannerStarts } = values;
  const fallback = useDefaultPlannerAgent();
  const agent = selection ?? fallback;
  const withPlanner = planner && repo.trim() !== '';
  const models = useAgentModels(isOpen && isActive && withPlanner, [agent.cli]);
  // The form started over.
  useLayoutEffect(() => setError(null), [baseline]);
  useEffect(() => onBusyChange?.(submitting), [submitting, onBusyChange]);

  // A phone's bar has room for Back and one action.
  const framed = useFramed();
  const canSubmit = !submitting && pending === null && title.trim() !== '';

  const submit = async () => {
    if (pending !== null) focusFirst();
    if (!canSubmit) return;
    const epic: NewEpic = {
      title: title.trim(),
      body,
      ...(repo.trim() && { repo: repo.trim() }),
      ...(withPlanner && {
        planner: true,
        planner_starts: plannerStarts,
        agent: agent.cli,
        ...(agent.model && { model: agent.model }),
        ...(agent.effort && { effort: agent.effort }),
      }),
    };
    setSubmitting(true);
    setError(null);
    const fail = (message: string, unanswered = false) => {
      setError(message);
      notify({ verb: 'create the epic', doing: 'creating the epic' }, unanswered);
    };
    try {
      const response = await fetch('/api/epics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(epic),
      });
      // Created, but its planner didn't start: its page can start one.
      const createdId = Number(response.headers.get('X-Oodi-Epic'));
      if (!response.ok && !createdId) {
        fail((await response.text()) || response.statusText);
        return;
      }
      const refused = response.ok ? null : (await response.text()) || response.statusText;
      const created = response.ok ? ((await response.json()) as EpicView).id : createdId;
      // Its page shows once the broadcast listing it arrives, which may follow the reply.
      await listed(created);
      if (!isCurrent()) return;
      const { showToast } = useStore.getState();
      if (refused) showToast(refused, 'error', { persistent: true });
      else showToast(`Epic E${created} created: ${title.trim()}`, 'success');
      done(values);
      onCreated(created);
    } catch (failure) {
      fail(failure instanceof Error ? failure.message : String(failure), true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col" onKeyDownCapture={submitKey(submit)}>
      <DialogBody className="flex flex-col gap-4 phone:gap-6">
        {pending !== null && <RepoConflict kind="epic" current={repo} wanted={pending} onChoose={choose} />}
        <div data-first-field>
          <TextInput
            label="Title"
            required
            tip="A short name for the outcome its tasks work toward."
            value={title}
            onChange={(title) => update({ title })}
            placeholder="Workspaces"
          />
        </div>
        <TextArea
          label="Goal"
          optional
          tip="Becomes index.md, the first doc of the epic's shared context, which every prompt of its tasks' agents quotes. Link other docs from it."
          value={body}
          onChange={(body) => update({ body })}
          rows={8}
        />
        <RepoField
          value={repo}
          onChange={(repo) => update({ repo })}
          label="Primary repository"
          tip="Optional. Where the epic's planner will work. Its tasks may be in any repository."
          required={false}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Checkbox
            label="Start a planner"
            tip={`${PLANNER_TIP} Needs a primary repository.`}
            checked={withPlanner}
            disabled={!repo.trim()}
            onChange={(planner) => update({ planner })}
          />
          {withPlanner && (
            <Checkbox
              label="Planner may start tasks"
              tip={PLANNER_STARTS_TIP}
              checked={plannerStarts}
              onChange={(plannerStarts) => update({ plannerStarts })}
            />
          )}
        </div>
        {withPlanner && (
          <AgentFields
            label="Planner"
            agent={agent}
            models={models[agent.cli]}
            onChange={(selection) => update({ selection })}
          />
        )}
        {error && (
          <Banner role="alert" status="error" title="Can't create the epic">
            {error}
          </Banner>
        )}
        {framed && unfinished && (
          <Button
            variant="ghost"
            disabled={submitting}
            className="min-h-11 self-start"
            onClick={() => onDiscard?.(discard)}
          >
            Discard
          </Button>
        )}
      </DialogBody>
      <DialogFooter data-form-footer>
        {!framed && (
          <>
            <SubmitHint label="create epic" />
            <Button
              variant="ghost"
              disabled={submitting || !unfinished}
              className="ml-auto"
              onClick={() => onDiscard?.(discard)}
            >
              Discard
            </Button>
          </>
        )}
        <Button variant="primary" disabled={!canSubmit} loading={submitting} onClick={() => void submit()}>
          Create epic
        </Button>
      </DialogFooter>
    </div>
  );
}
