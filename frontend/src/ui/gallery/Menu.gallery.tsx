import { Archive, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { Button, IconButton } from '../Button';
import { KeyCap } from '../KeyCap';
import { Menu, MenuCheckboxItem, MenuGroup, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator } from '../Menu';
import { Text } from '../Text';
import { States } from './States';

const PLACES = ['acme-api', 'docs', 'oodi', 'relay', 'website'];

/** A menu that filters its items, which are links. */
function Places() {
  const [filter, setFilter] = useState('');
  const first = useRef<HTMLDivElement>(null);
  const shown = PLACES.filter((name) => name.includes(filter));
  return (
    <Menu
      label="Go to a session"
      trigger={<Button>With a filter</Button>}
      filter={{ label: 'Filter sessions', value: filter, onChange: setFilter, target: first }}
      onOpenChange={(open) => open && setFilter('')}
    >
      {shown.map((name, i) => (
        <MenuItem key={name} ref={i === 0 ? first : undefined} to={`/s/${name}`}>
          {name}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuRadioGroup label="Sessions as a scrolling group" hideLabel scrolls value="docs" onChange={() => {}}>
        {Array.from({ length: 30 }, (_, i) => (
          <MenuRadioItem key={i} value={i ? `window-${i}` : 'docs'}>
            {i ? `window-${i}` : 'docs'}
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </Menu>
  );
}

export default function Menus() {
  const [last, setLast] = useState('Nothing picked yet');
  const [order, setOrder] = useState('newest');
  const [closed, setClosed] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Menu label="Task actions" align="end" trigger={<IconButton label="Task actions" icon={<MoreHorizontal />} />}>
          <MenuItem icon={<Pencil />} meta={<KeyCap keys="r" />} onClick={() => setLast('Rename')}>
            Rename
          </MenuItem>
          <MenuItem icon={<Archive />} description="It still runs" disabled onClick={() => setLast('Archive')}>
            Archive
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={<Trash2 />} destructive onClick={() => setLast('Delete')}>
            Delete
          </MenuItem>
        </Menu>
        <Menu
          label="View"
          className="w-64"
          header={<Text variant="supporting">Only on this device</Text>}
          trigger={<Button>View</Button>}
        >
          <MenuCheckboxItem checked={closed} onChange={setClosed}>
            Show closed tasks
          </MenuCheckboxItem>
          <MenuSeparator />
          <MenuRadioGroup label="Order" value={order} onChange={setOrder}>
            <MenuRadioItem value="newest">Newest first</MenuRadioItem>
            <MenuRadioItem value="name" description="From A to Z">
              By name
            </MenuRadioItem>
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuGroup label="Export">
            <MenuItem onClick={() => setLast('Copy')}>Copy as Markdown</MenuItem>
          </MenuGroup>
        </Menu>
        <Menu label="Long menu" trigger={<Button>Long menu</Button>}>
          {Array.from({ length: 40 }, (_, i) => (
            <MenuItem key={i} onClick={() => setLast(`Item ${i + 1}`)}>{`Item ${i + 1}`}</MenuItem>
          ))}
        </Menu>
        <Menu label="Sheet" sheet trigger={<Button>Always a sheet</Button>}>
          <MenuItem onClick={() => setLast('Sheet item')}>Sheet item</MenuItem>
        </Menu>
        <MemoryRouter>
          <Places />
        </MemoryRouter>
      </div>
      <Text as="p" role="status">
        {last}
      </Text>
      <States states={['disabled', 'loading']}>
        {(state) => (
          <Menu
            label={`Actions, ${state}`}
            trigger={
              <Button disabled={state === 'disabled'} loading={state === 'loading'}>{`Actions, ${state}`}</Button>
            }
          >
            <MenuItem>Never shown</MenuItem>
          </Menu>
        )}
      </States>
    </>
  );
}
