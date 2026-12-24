import { useState } from 'react';
import { Button } from '../Button';
import { Card } from '../Card';
import { List, ListRow } from '../ListRow';
import { Heading, Text } from '../Text';
import { States } from './States';

const WINDOWS = ['oodi › task-435', 'oodi › task-436', 'notes › main'];

function Choices() {
  const [selected, setSelected] = useState(WINDOWS[0]);
  const [muted, setMuted] = useState(0);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        {WINDOWS.map((name) => (
          <Card
            key={name}
            label={name}
            selected={name === selected}
            onClick={() => setSelected(name)}
            className="flex h-32 flex-col gap-2 p-2"
          >
            <div className="flex items-center gap-2">
              <Text mono lines={1} className="flex-1">
                {name}
              </Text>
              <Button size="sm" aria-label={`Mute ${name}`} onClick={() => setMuted(muted + 1)}>
                Mute
              </Button>
            </div>
            <div className="relative flex-1 overflow-hidden rounded-md bg-muted">
              <Text variant="code" className="absolute inset-0 p-2">
                $ just dev
              </Text>
            </div>
          </Card>
        ))}
      </div>
      <Text variant="supporting" role="status">
        {selected} is selected, muted {muted}×
      </Text>
    </>
  );
}

export default function Cards() {
  return (
    <>
      <div className="grid gap-6 sm:grid-cols-3">
        <Card className="p-3">Groups content in a page</Card>
        <Card elevation="md" className="p-3">
          Over a terminal, such as a widget
        </Card>
        <Card elevation="lg" className="p-3">
          Over it and in the way, such as a question
        </Card>
      </div>
      <Heading level={3}>Around a list</Heading>
      <Card className="px-3">
        <List divided aria-label="Tasks">
          <ListRow title="Core components" description="Merged" />
          <ListRow title="Remaining display components" description="Draft" />
        </List>
      </Card>
      <Heading level={3}>That opens or selects, beside its own controls</Heading>
      <Choices />
      <States states={['rest', 'hover', 'focus', 'pressed']}>
        {(state) => (
          <div className="flex flex-wrap gap-3">
            {[false, true].map((selected) => (
              <Card
                key={String(selected)}
                label={`${selected ? 'Selected' : 'Not selected'}, ${state}`}
                selected={selected}
                onClick={() => {}}
                className="p-3"
              >
                {selected ? 'Selected' : 'Not selected'}
              </Card>
            ))}
          </div>
        )}
      </States>
    </>
  );
}
