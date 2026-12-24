import { useState } from 'react';
import { Badge } from '../Badge';
import { Checkbox } from '../Checkbox';
import { Heading, Text } from '../Text';
import { States } from './States';

export default function Checkboxes() {
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  const [changes, setChanges] = useState(0);
  const [some, setSome] = useState<'some' | 'all' | 'none'>('some');
  return (
    <>
      <States states={['rest', 'hover', 'focus', 'pressed', 'disabled', 'invalid']}>
        {(state) => (
          <div className="flex flex-wrap gap-6">
            <Checkbox
              label={`Plan first, ${state}`}
              checked={on}
              onChange={(checked) => (setOn(checked), setChanges(changes + 1))}
              disabled={state === 'disabled'}
              disabledReason="The task runs already"
              error={state === 'invalid' ? 'This agent can’t plan.' : null}
            />
            <Checkbox
              label={`Review the plan, ${state}`}
              checked={off}
              onChange={(checked) => (setOff(checked), setChanges(changes + 1))}
              disabled={state === 'disabled'}
              error={state === 'invalid' ? 'Choose a reviewer first.' : null}
            />
          </div>
        )}
      </States>
      <Text as="p" role="status">{`${changes} changed`}</Text>
      <Heading level={3}>Variations</Heading>
      <div className="flex flex-col gap-3">
        <Checkbox label="Start a planner" tip="It splits the epic into tasks." checked={on} onChange={setOn} />
        <Checkbox
          label="Keep the workspace"
          description="Its branch and worktree stay until you delete them."
          checked={off}
          onChange={setOff}
        />
        <Checkbox
          label="All files"
          indeterminate={some === 'some'}
          checked={some === 'all'}
          onChange={(checked) => setSome(checked ? 'all' : 'none')}
        />
        <Checkbox label="Select this row" hideLabel checked={off} onChange={setOff} />
      </div>
      <Heading level={3}>Rows, pressed anywhere</Heading>
      <div className="flex max-w-sm flex-col">
        <Checkbox
          label="Claude Code"
          description="oodi › task-450"
          checked={on}
          onChange={setOn}
          end={<Badge>Idle</Badge>}
        />
        <Checkbox
          label="Codex"
          description="Waiting for a decision; answer it in its pane first"
          disabled
          checked={false}
          onChange={setOff}
          end={<Badge>Blocked</Badge>}
        />
        <Checkbox
          label="Gemini"
          description="oodi › a-window-with-a-very-long-name-that-has-no-spaces-to-wrap-at"
          checked={off}
          onChange={setOff}
          end={<Badge>Working, 2 shells, 1 monitor, 2 agents</Badge>}
        />
      </div>
    </>
  );
}
