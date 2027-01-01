import { useState } from 'react';
import { Ellipsis } from 'lucide-react';
import { Button, IconButton } from '../Button';
import { Card } from '../Card';
import { Checkbox } from '../Checkbox';
import { List, ListRow } from '../ListRow';
import { Menu, MenuItem } from '../Menu';
import { Heading, Text } from '../Text';
import { States } from './States';

const WINDOWS = ['oodi › task-435', 'oodi › task-436', 'notes › main'];

function Choices() {
  const [selected, setSelected] = useState(WINDOWS[0]);
  const [muted, setMuted] = useState(0);
  const [followed, setFollowed] = useState<string[]>([]);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        {WINDOWS.map((name) => (
          <Card
            key={name}
            label={name}
            selected={name === selected}
            onClick={() => setSelected(name)}
            className="flex h-44 flex-col gap-2 p-2"
          >
            <div className="flex items-center gap-2">
              <Text mono lines={1} className="flex-1">
                {name}
              </Text>
              <Button size="sm" aria-label={`Mute ${name}`} onClick={() => setMuted(muted + 1)}>
                Mute
              </Button>
              <Menu
                label={`Actions for ${name}`}
                align="end"
                trigger={<IconButton size="sm" label={`Actions for ${name}`} icon={<Ellipsis />} />}
              >
                <MenuItem onClick={() => setMuted(0)}>Unmute</MenuItem>
              </Menu>
            </div>
            <div className="relative flex-1 overflow-hidden rounded-md bg-muted">
              <Text variant="code" className="absolute inset-0 p-2">
                $ just dev
              </Text>
            </div>
            <Checkbox
              label="Follow"
              checked={followed.includes(name)}
              onChange={(on) => setFollowed(on ? [...followed, name] : followed.filter((other) => other !== name))}
            />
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
      <div className="relative">
        <Text variant="code" className="absolute inset-0 p-2">
          What is below shows through, as much as `popup-opacity` and `popup-blur` say.
        </Text>
        <Card elevation="md" glass className="m-3 p-3">
          Over the editor, such as its next keys
        </Card>
        <Card elevation="md" glass={30} focused className="m-3 p-3">
          One of Neovim's windows, with the keyboard and a 'winblend' of 30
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
      <Heading level={3}>Selected by dimming the others</Heading>
      <div className="flex flex-wrap gap-3">
        {['Agent 1', 'Agent 2', 'Agent 3'].map((name, i) => (
          <Card key={name} label={name} selected={i === 0} dimmed={i > 0} onClick={() => {}} className="p-3">
            {name}
          </Card>
        ))}
      </div>
    </>
  );
}
