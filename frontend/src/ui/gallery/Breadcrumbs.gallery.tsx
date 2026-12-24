import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { Breadcrumb, Breadcrumbs } from '../Breadcrumbs';
import { MenuItem } from '../Menu';
import { ScrollArea } from '../ScrollArea';
import { Heading, Text } from '../Text';

const PATH = ['home', 'ada', 'repos', 'oodi', 'frontend', 'src', 'components'];

function Directory({ label, wrap }: { label: string; wrap?: boolean }) {
  const [depth, setDepth] = useState(PATH.length);
  return (
    <Breadcrumbs label={label} wrap={wrap}>
      <Breadcrumb current={depth === 0} onClick={() => setDepth(0)}>
        /
      </Breadcrumb>
      {PATH.slice(0, depth).map((part, index) => (
        <Breadcrumb
          key={part}
          current={index === depth - 1}
          onClick={index === depth - 1 ? undefined : () => setDepth(index + 1)}
        >
          {part}
        </Breadcrumb>
      ))}
    </Breadcrumbs>
  );
}

export default function BreadcrumbLists() {
  const [session, setSession] = useState('oodi');
  return (
    <MemoryRouter>
      <Heading level={3}>Pages, with a menu</Heading>
      <Breadcrumbs label="Location">
        <Breadcrumb to="/sessions">Sessions</Breadcrumb>
        <Breadcrumb
          menu={{
            label: 'Session',
            items: ['oodi', 'notes', 'nix-config'].map((name) => (
              <MenuItem key={name} onClick={() => setSession(name)}>
                {name}
              </MenuItem>
            )),
          }}
        >
          <Text variant="inherit" mono>
            {session}
          </Text>
        </Breadcrumb>
        <Breadcrumb current>task-436</Breadcrumb>
      </Breadcrumbs>
      <Heading level={3}>Directories</Heading>
      <Directory label="Current directory" />
      <Heading level={3}>On one line</Heading>
      <ScrollArea label="Path" axis="x" className="max-w-xs">
        <Directory label="Current directory, on one line" wrap={false} />
      </ScrollArea>
    </MemoryRouter>
  );
}
