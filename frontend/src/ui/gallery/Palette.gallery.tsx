import { useMemo, useState } from 'react';
import { Button } from '../Button';
import { KeyCap } from '../KeyCap';
import { KeyHint } from '../KeyHint';
import { Palette } from '../Palette';
import { Text } from '../Text';

const COMMANDS = [
  { id: 'split', label: 'Split pane', description: 'C-a, then %', keys: 'ctrl+shift+5' },
  { id: 'rename', label: 'Rename window', description: 'C-a, then ,', keys: null },
  { id: 'zoom', label: 'Zoom pane', description: 'C-a, then z', keys: null },
  { id: 'settings', label: 'Open settings', description: '', keys: 'mod+,' },
];
type Command = (typeof COMMANDS)[number];

const row = ({ label, description, keys }: Command) => ({
  title: <Text mono>{label}</Text>,
  description: description || undefined,
  meta: keys && <KeyCap keys={keys} />,
});

export default function Palettes() {
  const [open, setOpen] = useState<'narrow' | 'wide' | null>(null);
  const [query, setQuery] = useState('');
  const [last, setLast] = useState('Nothing');
  const items = useMemo(() => COMMANDS.filter(({ label }) => label.toLowerCase().includes(query)), [query]);
  const show = (kind: 'narrow' | 'wide') => {
    setQuery('');
    setOpen(kind);
  };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => show('narrow')}>Open palette</Button>
        <Button onClick={() => show('wide')}>Open wide palette</Button>
      </div>
      <Text role="status">{last} ran.</Text>
      {open && (
        <Palette
          label="Commands"
          fieldLabel="Search commands"
          placeholder="Search…"
          wide={open === 'wide'}
          query={query}
          onQuery={setQuery}
          items={items}
          row={row}
          heading={open === 'wide' && !query ? 'Recent' : undefined}
          empty={<>No commands match “{query}”.</>}
          end={open === 'wide' && <Text variant="supporting">all kinds</Text>}
          onPick={(command) => {
            setLast(command.label);
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
          footer={
            <div className="flex flex-wrap items-center gap-4">
              <KeyHint keys={['up', 'down']} label="navigate" />
              <KeyHint keys={['enter']} label="run" />
              <KeyHint className="ms-auto" keys={['esc']} label="close" />
            </div>
          }
        />
      )}
    </>
  );
}
