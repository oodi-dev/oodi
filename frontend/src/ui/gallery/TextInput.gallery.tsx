import { ColorSwatch } from '../ColorSwatch';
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
  const [pattern, setPattern] = useState('(');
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
          aria-label="Layer color value"
          mono
          value={color}
          onChange={setColor}
          icon={<ColorSwatch label="Pick layer color" value={color} onChange={setColor} />}
        />
        <TextInput
          label="Find"
          hideLabel
          mono
          size="sm"
          value={pattern}
          onChange={setPattern}
          error={pattern === '(' ? 'Not a valid regular expression' : null}
          errorInside
        />
        <TextInput label="Verified path" value={name} onChange={setName} success />
        <TextInput label="Small" size="sm" value={name} onChange={setName} />
        <TextInput label="Large" size="lg" value={name} onChange={setName} />
        <TextInput label="Read only" readOnly clearable value={name} onChange={setName} />
      </div>
    </>
  );
}
