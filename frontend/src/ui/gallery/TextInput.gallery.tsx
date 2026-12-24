import { Search } from 'lucide-react';
import { useState } from 'react';
import { FALLBACK_DARK_THEME } from '../../state/startupTheme';
import { TextInput } from '../Field';
import { Heading } from '../Text';
import { States } from './States';

export default function TextInputs() {
  const [name, setName] = useState('work');
  const [query, setQuery] = useState('oodi');
  const [color, setColor] = useState(FALLBACK_DARK_THEME.blue);
  const [empty, setEmpty] = useState('');
  return (
    <>
      <States>
        {(state) => (
          <TextInput
            label={`Session name, ${state}`}
            value={state === 'invalid' ? '' : name}
            onChange={setName}
            disabled={state === 'disabled'}
            aria-busy={state === 'loading' || undefined}
            description={state === 'loading' ? 'Checking the name…' : 'Shown in the tab.'}
            error={state === 'invalid' ? 'Enter a session name.' : null}
            required
            mono
            className="max-w-sm"
          />
        )}
      </States>
      <Heading level={3}>Variations</Heading>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextInput
          label="Search"
          hideLabel
          type="search"
          icon={<Search />}
          clearable
          value={query}
          onChange={setQuery}
        />
        <TextInput
          label="Host"
          optional
          tip="The name other machines use to reach this one."
          value={empty}
          onChange={setEmpty}
          placeholder="oodi.example"
          warning="It isn't reachable from here."
        />
        <TextInput
          label="Layer color"
          mono
          value={color}
          onChange={setColor}
          icon={
            <input
              type="color"
              aria-label="Pick layer color"
              className="size-5 cursor-pointer focus-ring"
              value={/^#[0-9a-f]{6}$/i.test(color) ? color : FALLBACK_DARK_THEME.blue}
              onChange={(event) => setColor(event.target.value)}
            />
          }
        />
        <TextInput label="Small" size="sm" value={name} onChange={setName} />
        <TextInput label="Large" size="lg" value={name} onChange={setName} />
        <TextInput label="Read only" readOnly clearable value={name} onChange={setName} />
      </div>
    </>
  );
}
