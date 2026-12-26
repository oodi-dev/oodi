import { useState } from 'react';
import { SectionNav } from '../SectionNav';
import { Text } from '../Text';
import { States } from './States';

const sections = ['General', 'Notifications', 'Terminal'].map((label) => ({ label, value: label }));
export default function SectionNavs() {
  const [value, onChange] = useState('General');
  const props = { sections, value, onChange, className: 'w-48' };
  return (
    <>
      {(['md', 'sm'] as const).map((size) => (
        <States key={size} states={['rest', 'hover', 'focus', 'pressed']}>
          {(state) => <SectionNav {...props} label={`Sections ${size} ${state}`} size={size} />}
        </States>
      ))}
      <SectionNav
        {...props}
        label="Matches"
        searching
        sections={[
          {
            label: 'Terminal',
            value: 'Terminal',
            meta: (
              <Text variant="supporting" tabular>
                3
              </Text>
            ),
            'aria-label': 'Terminal, 3 found',
          },
        ]}
      />
      <SectionNav {...props} label="Standalone" standalone />
      <SectionNav {...props} label="A phone’s list" standalone value={null} />
    </>
  );
}
