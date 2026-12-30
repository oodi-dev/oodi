import { useState } from 'react';
import { ViewerHints } from '../ViewerHints';
import { Text } from '../Text';

export default function ViewerHintsExample() {
  const [expanded, setExpanded] = useState(false);
  const [last, press] = useState('None');
  return (
    <div className="flex h-60 flex-col">
      <Text className="flex-1">Last key: {last}</Text>
      <ViewerHints
        hints={{
          groups: {
            Move: [
              { keys: ['j', 'k'], label: 'navigate' },
              { keys: ['ctrl+d', 'ctrl+u'], label: 'scroll' },
            ],
            File: [
              { keys: ['enter'], label: 'open' },
              { keys: ['p'], label: 'paste', disabled: true },
            ],
            Find: [
              { keys: ['/'], label: 'filter' },
              { keys: ['f', 's'], label: 'search' },
            ],
            View: [{ keys: ['m'], label: 'maximize' }],
          },
          shortcuts: ['enter', '/', 'f', 'p', 'm'],
        }}
        close={{ keys: ['esc', 'q'], label: 'close' }}
        expanded={expanded}
        onPress={(key) => (key === '?' ? setExpanded(!expanded) : press(key))}
      />
    </div>
  );
}
