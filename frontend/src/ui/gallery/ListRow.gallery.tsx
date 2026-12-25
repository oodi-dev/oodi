import { Bot, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { Badge, BadgeLink } from '../Badge';
import { Button, IconButton } from '../Button';
import { KeyCap } from '../KeyCap';
import { List, ListRow, RowTrigger } from '../ListRow';
import { Menu, MenuItem } from '../Menu';
import { StateDot } from '../StateDot';
import { Heading, Text } from '../Text';
import { States } from './States';

const TASKS = [
  { id: 431, title: 'Core components', shape: 'working', state: 'Running', age: '3m' },
  {
    id: 432,
    title: 'Dialogs, menus, selectors, tooltips and text fields',
    shape: 'pending',
    state: 'Draft',
    age: '2h',
  },
  { id: 434, title: 'Investigate chat scrolling', shape: 'done', state: 'Accepted', age: '1d' },
] as const;

export default function ListRows() {
  const [selected, setSelected] = useState<number>(431);
  return (
    <MemoryRouter>
      <Heading level={3} id="tasks">
        Rows that open
      </Heading>
      <List aria-labelledby="tasks">
        {TASKS.map(({ id, title, shape, state, age }) => (
          <ListRow
            key={id}
            align="start"
            media={<StateDot shape={shape} label={state} />}
            title={
              <Text lines={1}>
                <Text variant="inherit" color="secondary" tabular>
                  T{id}
                </Text>{' '}
                {title}
              </Text>
            }
            description={state}
            meta={
              <>
                <Badge variant="blue">E44</Badge>
                <Text variant="supporting" tabular>
                  {age}
                </Text>
              </>
            }
            selected={id === selected}
            onClick={() => setSelected(id)}
          />
        ))}
      </List>
      <Heading level={3} id="opens-menu">
        One that opens a menu
      </Heading>
      <List aria-labelledby="opens-menu">
        <ListRow media={<Pencil aria-hidden className="size-4" />} title="New task" onClick={() => {}} />
        <li>
          <Menu label="New chat" trigger={<RowTrigger icon={<Bot />}>New chat</RowTrigger>}>
            <MenuItem>Claude Code</MenuItem>
            <MenuItem>Codex</MenuItem>
          </Menu>
        </li>
      </List>
      <Heading level={3} id="linked">
        With a link below their age
      </Heading>
      <List aria-labelledby="linked">
        {TASKS.map(({ id, title, shape, state, age }) => (
          <ListRow
            key={id}
            align="start"
            wrap
            media={<StateDot shape={shape} label={state} />}
            title={<Text lines={1}>{title}</Text>}
            description={state}
            actions={id === 431 && <Button size="sm">Go to pane</Button>}
            end={
              <>
                <Text variant="supporting" tabular>
                  {age}
                </Text>
                <BadgeLink to="/epics/44" variant="blue">
                  E44
                </BadgeLink>
              </>
            }
            selected={id === selected}
            onClick={() => setSelected(id)}
          />
        ))}
      </List>
      <Heading level={3}>With controls of its own</Heading>
      <Agents />
      <Heading level={3}>That only show something</Heading>
      <List aria-label="Passkeys" divided>
        {['MacBook', 'iPhone'].map((name) => (
          <ListRow
            key={name}
            title={name}
            description="Added on 3 December, last used today"
            actions={
              <>
                <IconButton size="sm" label={`Rename ${name}`} tooltip="Rename" icon={<Pencil />} />
                <IconButton size="sm" label={`Remove ${name}`} tooltip="Remove" icon={<Trash2 />} />
              </>
            }
          />
        ))}
      </List>
      <List aria-label="Access tokens" divided mono>
        {['Laptop', 'Backup script'].map((name) => (
          <ListRow
            key={name}
            title={name}
            actions={<IconButton size="sm" label={`Revoke ${name}`} tooltip="Revoke" icon={<Trash2 />} />}
          />
        ))}
      </List>
      <List aria-label="Keys" divided>
        <ListRow selected className="-mx-2 px-2" title="Search" meta={<KeyCap keys="/" />} />
        <ListRow title="Command palette" meta={<KeyCap keys="ctrl+p" />} />
      </List>
      <Heading level={3}>With the keyboard&apos;s place, while the focus is in a filter</Heading>
      <List aria-label="Matches">
        {['main', 'design-system'].map((name, index) => (
          <ListRow key={name} title={name} selected={!index} cursor={!index} onClick={() => {}} />
        ))}
      </List>
      <Heading level={3}>Options of a field, with keys below where there is no room</Heading>
      <Options />
      <Heading level={3}>Dense summary</Heading>
      <List aria-label="Changed files" mono>
        <ListRow dense title="src/main.ts" meta="+4" onClick={() => {}} />
        <ListRow dense title="src/lib.ts" meta="−2" onClick={() => {}} />
      </List>
      <Heading level={3}>States</Heading>
      <States states={['rest', 'hover', 'focus', 'pressed', 'disabled']}>
        {(state) => (
          <List aria-label={state}>
            {[false, true].map((selected) => (
              <ListRow
                key={String(selected)}
                title={selected ? 'Selected' : 'Not selected'}
                description="feature/login"
                meta={<Badge variant="purple">Planner</Badge>}
                selected={selected}
                disabled={state === 'disabled'}
                onClick={() => {}}
              />
            ))}
          </List>
        )}
      </States>
    </MemoryRouter>
  );
}

function Options() {
  const [ran, setRan] = useState('Nothing');
  return (
    <>
      <div role="listbox" aria-label="Commands" className="max-w-80">
        {['Format document', 'Rename symbol', 'Stage hunk'].map((name, index) => (
          <ListRow
            key={name}
            role="option"
            aria-selected={!index}
            title={name}
            description="A description that wraps, as an option has no tooltip."
            meta={
              <>
                <KeyCap keys="ctrl+shift+i" />
                <KeyCap keys="alt+f" />
              </>
            }
            selected={!index}
            cursor={!index}
            disabled={index === 2}
            onClick={() => setRan(name)}
          />
        ))}
      </div>
      <Text variant="supporting">{ran} ran.</Text>
    </>
  );
}

function Agents() {
  const [opened, setOpened] = useState('Nothing');
  return (
    <>
      <List aria-label="Agents">
        <ListRow
          wrap
          media={<Bot className="size-4" aria-hidden />}
          title="Implement the core components"
          description="Runs in oodi › task-431"
          meta={<Text variant="supporting">3m</Text>}
          onClick={() => setOpened('The agent')}
          actions={
            <>
              <Button size="sm" onClick={() => setOpened('Its chat')}>
                Chat
              </Button>
              <Button size="sm" onClick={() => setOpened('Its pane')}>
                Go to pane
              </Button>
              <Button size="sm" onClick={() => setOpened('Its transcript')}>
                Transcript
              </Button>
              <Button size="sm" onClick={() => setOpened('Its workspace')}>
                Workspace
              </Button>
            </>
          }
        />
      </List>
      <Text variant="supporting" role="status">
        {opened} is open. In a narrow row the controls have a line of their own.
      </Text>
    </>
  );
}
