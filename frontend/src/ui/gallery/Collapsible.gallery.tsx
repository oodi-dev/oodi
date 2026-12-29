import { useState } from 'react';
import { Button } from '../Button';
import { Collapsible } from '../Collapsible';
import { Text } from '../Text';
import { States } from './States';

export default function Collapsibles() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Collapsible label="Closed epics" open={open} onOpenChange={setOpen}>
        <Button onClick={() => setOpen(false)}>Hide closed epics</Button>
      </Collapsible>
      <Collapsible
        label="Report"
        actions={
          <Button size="sm" onClick={() => setOpen(true)}>
            Show closed epics
          </Button>
        }
      >
        <Text>Three epics finished this week.</Text>
      </Collapsible>
      <States states={['rest', 'hover', 'focus', 'pressed', 'disabled']}>
        {(state) => (
          <div className="grid gap-2 sm:grid-cols-2">
            <Collapsible label={`Thought, ${state}`} disabled={state === 'disabled'}>
              <Text>Reading the task report.</Text>
            </Collapsible>
            <Collapsible label={`Plan, ${state}`} defaultOpen disabled={state === 'disabled'}>
              <Text>Check the changes and run tests.</Text>
            </Collapsible>
          </div>
        )}
      </States>
    </>
  );
}
