import { useState } from 'react';
import { List as ListIcon, ChartGantt } from 'lucide-react';
import { SegmentedControl } from '../SegmentedControl';
import { Heading, Text } from '../Text';
import { States } from './States';

const OUTCOMES = [
  { value: 'pull_request', label: 'Pull request' },
  { value: 'report', label: 'Report' },
] as const;
const LAYOUTS = [
  { value: 'list', label: 'List', icon: <ListIcon /> },
  { value: 'timeline', label: 'Timeline', icon: <ChartGantt /> },
] as const;

export default function SegmentedControls() {
  const [outcome, setOutcome] = useState<'pull_request' | 'report'>('pull_request');
  const [layout, setLayout] = useState<'list' | 'timeline'>('list');
  const [side, setSide] = useState<'pull_request' | 'report' | null>(null);
  const [kind, setKind] = useState('Epics');
  const [picks, setPicks] = useState(0);
  return (
    <>
      <States states={['rest', 'hover', 'focus', 'pressed', 'disabled', 'invalid']}>
        {(state) => (
          <SegmentedControl
            label={`Outcome, ${state}`}
            tip="What the task delivers."
            options={OUTCOMES}
            value={outcome}
            onChange={(value) => (setOutcome(value), setPicks(picks + 1))}
            disabled={state === 'disabled'}
            disabledReason="The task runs already"
            error={state === 'invalid' ? 'Choose what the task delivers.' : null}
          />
        )}
      </States>
      <Text as="p" role="status">{`${picks} picked`}</Text>
      <Heading level={3}>Icon only, in a small toolbar</Heading>
      <SegmentedControl
        label="Tasks layout"
        hideLabel
        size="sm"
        iconOnly
        options={LAYOUTS}
        value={layout}
        onChange={setLayout}
      />
      <Heading level={3}>Narrow phone on its side</Heading>
      <SegmentedControl
        label="Kind"
        hideLabel
        fill
        className="w-56"
        options={['Epics', 'Tasks', 'Workspaces'].map((value) => ({ value, label: value }))}
        value={kind}
        onChange={setKind}
      />
      <Heading level={3}>Without a choice yet</Heading>
      <SegmentedControl
        label="Side"
        fill
        description="Which version to keep."
        options={OUTCOMES}
        value={side}
        onChange={setSide}
      />
    </>
  );
}
