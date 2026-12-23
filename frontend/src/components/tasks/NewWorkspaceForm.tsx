import { useEffect, useLayoutEffect, useState } from 'react';
import { Layout, LayoutContent, LayoutFooter, HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Selector } from '@astryxdesign/core/Selector';
import { Button } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import type { AgentSpec, NewWorkspace, Workspace, WorkspaceInterface } from '../../generated/protocol';
import { useStore } from '../../state/store';
import { TASK_AGENTS } from '../../lib/agents';
import { repoRules } from '../../lib/keptForm';
import { defaultAgent } from '../../lib/tasks';
import { AgentFields, RepoField, useAgentModels } from './NewTaskDialog';
import { RepoConflict, SubmitHint, submitKey, useFailureNotice, useKeptForm, type NewFormProps } from './newForm';

interface Props extends NewFormProps {
  /** The repository to start from, such as the active pane's. */
  repo: string;
  /** Called with the new workspace's number; the dialog closes. */
  onCreated: (id: number) => void;
}

type Start = 'new' | 'branch' | 'ref';

// The last agent and interface, per browser.
const DEFAULTS_KEY = 'oodi-workspace-defaults';

interface Defaults {
  repo: string;
  agent: AgentSpec | null;
  interface: WorkspaceInterface | null;
}

function loadDefaults(): Defaults {
  try {
    const saved = JSON.parse(localStorage.getItem(DEFAULTS_KEY) ?? 'null') as Partial<Defaults> | null;
    const agent = saved?.agent;
    return {
      repo: typeof saved?.repo === 'string' ? saved.repo : '',
      agent: agent && TASK_AGENTS.some((c) => c.value === agent.cli) ? agent : null,
      interface: ['chat', 'terminal', 'none'].includes(saved?.interface ?? '') ? saved!.interface! : null,
    };
  } catch {
    return { repo: '', agent: null, interface: null };
  }
}

const INTERFACES: { value: WorkspaceInterface; label: string }[] = [
  { value: 'chat', label: 'An agent in a chat' },
  { value: 'terminal', label: 'An agent in a terminal' },
  { value: 'none', label: 'No agent' },
];

interface Values {
  repo: string;
  prompt: string;
  title: string;
  start: Start;
  base: string;
  branch: string;
  ref: string;
  agent: AgentSpec;
  iface: WorkspaceInterface;
}

const RULES = repoRules<Values>();

/** A standalone workspace: a worktree and window for work outside tasks, with an optional first agent. */
export function NewWorkspaceForm({ repo: initialRepo, onBusyChange, onCreated, ...opened }: Props) {
  const { isOpen, isActive, onDiscard } = opened;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { isCurrent, notify } = useFailureNotice('workspace', opened);
  const config = useStore((s) => s.config);
  const { values, baseline, pending, unfinished, rootRef, focusFirst, update, choose, discard, done } = useKeptForm({
    ...opened,
    held: submitting || error !== null,
    preset: initialRepo || null,
    defaults: (): Values => {
      const saved = loadDefaults();
      const preferred = TASK_AGENTS.find((agent) => agent.value === config?.chat_default_agent);
      return {
        repo: initialRepo || saved.repo,
        prompt: '',
        title: '',
        start: 'new',
        base: '',
        branch: '',
        ref: '',
        agent: saved.agent ?? defaultAgent(preferred?.value),
        iface: saved.interface ?? config?.workspace_interface ?? 'chat',
      };
    },
    rules: RULES,
  });
  const { repo, prompt, title, start, base, branch, ref, agent, iface } = values;
  const models = useAgentModels(isOpen && isActive && iface !== 'none', [agent.cli]);
  // The form started over.
  useLayoutEffect(() => setError(null), [baseline]);
  useEffect(() => onBusyChange?.(submitting), [submitting, onBusyChange]);

  const missing = !repo.trim() || (start === 'branch' && !branch.trim()) || (start === 'ref' && !ref.trim());
  const canSubmit = !submitting && pending === null && !missing;

  const submit = async () => {
    if (pending !== null) focusFirst();
    if (!canSubmit) return;
    const workspace: NewWorkspace = {
      repo: repo.trim(),
      ...(title.trim() && { title: title.trim() }),
      ...(prompt.trim() && iface !== 'none' && { prompt }),
      ...(start !== 'ref' && base.trim() && { base: base.trim() }),
      ...(start === 'branch' && { branch: branch.trim() }),
      ...(start === 'ref' && { ref: ref.trim() }),
      interface: iface,
      ...(iface !== 'none' && {
        agent: agent.cli,
        ...(agent.model && { model: agent.model }),
        ...(agent.effort && { effort: agent.effort }),
      }),
    };
    setSubmitting(true);
    setError(null);
    const fail = (message: string, unanswered = false) => {
      setError(message);
      notify({ verb: 'create the workspace', doing: 'creating the workspace' }, unanswered);
    };
    try {
      const response = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(workspace),
      });
      if (!response.ok) {
        fail((await response.text()) || response.statusText);
        return;
      }
      const created = (await response.json()) as Workspace;
      if (!isCurrent()) return;
      try {
        localStorage.setItem(DEFAULTS_KEY, JSON.stringify({ repo: workspace.repo, agent, interface: iface }));
      } catch {}
      useStore.getState().showToast(`Workspace W${created.id} setting up: ${created.title}`, 'success');
      done(values);
      onCreated(created.id);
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
              {pending !== null && <RepoConflict kind="workspace" current={repo} wanted={pending} onChoose={choose} />}
              <VStack data-first-field>
                <RepoField value={repo} onChange={(repo) => update({ repo })} />
              </VStack>
              <HStack gap={2} vAlign="end" wrap="wrap">
                <Selector
                  label="Check out"
                  width={220}
                  options={[
                    { value: 'new', label: 'A new branch' },
                    { value: 'branch', label: 'A branch by name' },
                    { value: 'ref', label: 'A ref, detached' },
                  ]}
                  value={start}
                  onChange={(value) => update({ start: value as Start })}
                />
                {start === 'branch' && (
                  <TextInput
                    label="Branch"
                    isRequired
                    labelTooltip="A branch to work on: a local one, which cleanup never deletes; else the remote's, through a local branch tracking it that oodi makes and cleanup deletes, keeping the remote's; else a new branch of that name."
                    value={branch}
                    onChange={(branch) => update({ branch })}
                    width={240}
                    controlClassName="btm-mono"
                  />
                )}
                {start === 'ref' && (
                  <TextInput
                    label="Ref"
                    isRequired
                    labelTooltip="A tag, branch, or commit to check out with no branch, such as to try a release."
                    value={ref}
                    onChange={(ref) => update({ ref })}
                    placeholder="v1.2.0"
                    width={240}
                    controlClassName="btm-mono"
                  />
                )}
                {start !== 'ref' && (
                  <TextInput
                    label="Base branch"
                    isOptional
                    labelTooltip={
                      start === 'new'
                        ? 'Where the new ws-N branch starts. Empty: the remote’s default branch.'
                        : 'Where a new branch of that name starts. Empty: the remote’s default branch.'
                    }
                    value={base}
                    onChange={(base) => update({ base })}
                    placeholder="The remote's default branch"
                    width={240}
                    controlClassName="btm-mono"
                  />
                )}
              </HStack>
              <HStack gap={2} vAlign="end" wrap="wrap">
                <Selector
                  label="Start"
                  labelTooltip="An agent starts in the workspace's window once it's set up, as a chat or in a terminal. The default is [workspaces] interface, else [tasks] interface."
                  width={220}
                  options={INTERFACES}
                  value={iface}
                  onChange={(value) => update({ iface: value as WorkspaceInterface })}
                />
                {iface !== 'none' && (
                  <AgentFields
                    label="First"
                    agent={agent}
                    models={models[agent.cli]}
                    onChange={(agent) => update({ agent })}
                  />
                )}
              </HStack>
              {iface !== 'none' && (
                <TextArea
                  label="Prompt"
                  isOptional
                  labelTooltip="The agent's first prompt, sent as written. Without one, the agent waits for you."
                  value={prompt}
                  onChange={(prompt) => update({ prompt })}
                  rows={6}
                />
              )}
              <TextInput
                label="Title"
                isOptional
                labelTooltip="How the Workspaces page lists it. Empty: the prompt's first line, else the branch."
                value={title}
                onChange={(title) => update({ title })}
                placeholder={prompt.trim().split('\n', 1)[0] || branch.trim() || ref.trim() || 'ws-N'}
              />
              {error && <Banner status="error" title="Can't create the workspace" description={error} />}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider>
            <HStack gap={2} hAlign="between" vAlign="center" wrap="wrap" data-form-footer>
              <SubmitHint label="create workspace" />
              <HStack gap={2} className="ml-auto">
                <Button
                  label="Discard"
                  variant="ghost"
                  isDisabled={submitting || !unfinished}
                  onClick={() => onDiscard?.(discard)}
                />
                <Button
                  label="Create workspace"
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
