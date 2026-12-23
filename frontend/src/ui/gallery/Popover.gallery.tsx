import { useState } from 'react';
import { Button } from '../Button';
import { TextInput } from '../Field';
import { Popover } from '../Popover';
import { Text } from '../Text';

export default function Popovers() {
  const [name, setName] = useState('work');
  return (
    <div className="flex flex-wrap gap-2">
      <Popover label="Plan limits" trigger={<Button>Details</Button>} className="w-80">
        <Text>Two of five agents run.</Text>
      </Popover>
      <Popover label="Rename session" side="top" align="start" trigger={<Button>Rename</Button>} className="w-80">
        <TextInput label="Session name" value={name} onChange={setName} autoFocus mono />
      </Popover>
      <Popover label="Never shown" trigger={<Button disabled>Disabled</Button>}>
        Never shown
      </Popover>
    </div>
  );
}
