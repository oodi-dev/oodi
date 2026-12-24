import { GitBranch } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '../Badge';
import { Card } from '../Card';
import { Selector, type SelectorOption } from '../Selector';
import { Heading, Text } from '../Text';
import { States } from './States';

const BRANCHES: SelectorOption[] = [
  { value: 'main', label: 'main', icon: <GitBranch /> },
  { value: 'design-system', label: 'design-system', icon: <GitBranch />, description: 'Every task of the epic' },
  { value: 'old', label: 'old', icon: <GitBranch />, description: 'Checked out elsewhere', disabled: true },
];
const MODELS = [
  { title: 'Claude', options: ['Opus', 'Sonnet', 'Haiku'].map((label) => ({ value: label, label })) },
  { title: 'Codex', options: ['Large', 'Small'].map((label) => ({ value: label, label })) },
];
const REPOS = Array.from({ length: 60 }, (_, i) => ({ value: `repo-${i + 1}`, label: `repo-${i + 1}` }));

export default function Selectors() {
  const [branch, setBranch] = useState('main');
  const [model, setModel] = useState<string | null>(null);
  const [repo, setRepo] = useState('repo-1');
  const [profile, setProfile] = useState<string | null>(null);
  const [picks, setPicks] = useState(0);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Selector
          label="Base branch"
          tip="The task's branch starts here."
          description="Options with a second line"
          options={BRANCHES}
          value={branch}
          onChange={(value) => {
            setBranch(value);
            setPicks(picks + 1);
          }}
        />
        <Selector label="Model" optional options={MODELS} value={model} onChange={setModel} placeholder="Default" />
        <Selector label="Repository" search="Find a repository" options={REPOS} value={repo} onChange={setRepo} />
        <Selector
          label="Agent"
          options={[{ value: 'claude', label: 'Claude', content: <Badge>Claude</Badge> }]}
          value="claude"
          onChange={() => {}}
          warning="It reaches its limit soon."
        />
        <Selector label="Tags" options={[]} value={null} onChange={() => {}} emptyText="No tags yet" />
      </div>
      <Text as="p" role="status">{`${picks} picked`}</Text>
      <Heading level={3}>In a toolbar</Heading>
      <div className="flex gap-2">
        <Selector
          label="Branch filter"
          hideLabel
          variant="button"
          size="sm"
          options={BRANCHES}
          value={branch}
          onChange={setBranch}
        />
      </div>
      {/* On a dialog's fill, where a neutral one has the least contrast. */}
      <Card elevation="md" className="px-3">
        <States states={['rest', 'hover', 'focus', 'pressed']}>
          {(state) => (
            <Selector
              label={`Known branches, ${state}`}
              hideLabel
              variant="button"
              placeholder="Known branches"
              options={BRANCHES}
              value={null}
              onChange={() => {}}
            />
          )}
        </States>
      </Card>
      <Heading level={3}>Required in a form</Heading>
      <form aria-label="Task" className="grid gap-4 sm:grid-cols-2">
        <Selector label="Profile" required options={BRANCHES} value={profile} onChange={setProfile} />
        <Selector
          label="Unused profile"
          required
          disabled
          disabledReason="The draft has one"
          description="For the next task"
          options={BRANCHES}
          value={null}
          onChange={() => {}}
        />
      </form>
      <States>
        {(state) => (
          <Selector
            label={`Branch, ${state}`}
            options={BRANCHES}
            value={branch}
            onChange={setBranch}
            disabled={state === 'disabled'}
            disabledReason="The task runs already"
            loading={state === 'loading'}
            error={state === 'invalid' ? 'This branch is gone.' : null}
            className="max-w-sm"
          />
        )}
      </States>
    </>
  );
}
