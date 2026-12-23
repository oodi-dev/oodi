import { useEffect, useLayoutEffect, useState } from 'react';
import { Layout, LayoutContent, LayoutFooter, HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Button } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import type { AgentSpec, EpicView, NewEpic } from '../../generated/protocol';
import { useStore } from '../../state/store';
import { TASK_AGENTS } from '../../lib/agents';
import { repoRules } from '../../lib/keptForm';
import { defaultAgent } from '../../lib/tasks';
import { CheckboxField } from '../FormFields';
import { AgentFields, RepoField, useAgentModels } from './NewTaskDialog';
import { PLANNER_STARTS_TIP, PLANNER_TIP } from './EpicPage';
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
  const defaultCli = useStore((s) => s.config?.epics_agent ?? s.config?.chat_default_agent);
  const preferred = TASK_AGENTS.find((agent) => agent.value === defaultCli);
  const agent = selection ?? defaultAgent(preferred?.value);
  const withPlanner = planner && repo.trim() !== '';
  const models = useAgentModels(isOpen && isActive && withPlanner, [agent.cli]);
  // The form started over.
  useLayoutEffect(() => setError(null), [baseline]);
  useEffect(() => onBusyChange?.(submitting), [submitting, onBusyChange]);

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
    <VStack ref={rootRef} className="h-full min-h-0" onKeyDownCapture={submitKey(submit)}>
      <Layout
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              {pending !== null && <RepoConflict kind="epic" current={repo} wanted={pending} onChoose={choose} />}
              <VStack data-first-field>
                <TextInput
                  label="Title"
                  isRequired
                  labelTooltip="A short name for the outcome its tasks work toward."
                  value={title}
                  onChange={(title) => update({ title })}
                  placeholder="Workspaces"
                />
              </VStack>
              <TextArea
                label="Goal"
                isOptional
                labelTooltip="Becomes index.md, the first doc of the epic's shared context, which every prompt of its tasks' agents quotes. Link other docs from it."
                value={body}
                onChange={(body) => update({ body })}
                rows={8}
              />
              <RepoField
                value={repo}
                onChange={(repo) => update({ repo })}
                label="Primary repository"
                tooltip="Optional. Where the epic's planner will work. Its tasks may be in any repository."
                isRequired={false}
              />
              <HStack gap={4} vAlign="center" wrap="wrap">
                <CheckboxField
                  label="Start a planner"
                  labelTooltip={`${PLANNER_TIP} Needs a primary repository.`}
                  value={withPlanner}
                  isDisabled={!repo.trim()}
                  onChange={(planner) => update({ planner })}
                />
                {withPlanner && (
                  <CheckboxField
                    label="Planner may start tasks"
                    labelTooltip={PLANNER_STARTS_TIP}
                    value={plannerStarts}
                    onChange={(plannerStarts) => update({ plannerStarts })}
                  />
                )}
              </HStack>
              {withPlanner && (
                <AgentFields
                  label="Planner"
                  agent={agent}
                  models={models[agent.cli]}
                  onChange={(selection) => update({ selection })}
                />
              )}
              {error && <Banner status="error" title="Can't create the epic" description={error} />}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider>
            <HStack gap={2} hAlign="between" vAlign="center" wrap="wrap" data-form-footer>
              <SubmitHint label="create epic" />
              <HStack gap={2} className="ml-auto">
                <Button
                  label="Discard"
                  variant="ghost"
                  isDisabled={submitting || !unfinished}
                  onClick={() => onDiscard?.(discard)}
                />
                <Button
                  label="Create epic"
                  variant="primary"
                  isDisabled={!canSubmit}
                  isLoading={submitting}
                  onClick={() => void submit()}
                />
              </HStack>
            </HStack>
          </LayoutFooter>
        }
      />
    </VStack>
  );
}
