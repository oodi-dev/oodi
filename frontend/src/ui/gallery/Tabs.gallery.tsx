import { FileText } from 'lucide-react';
import { useState } from 'react';
import { StateDot } from '../StateDot';
import { Tab, TabList, TabPanel, Tabs } from '../Tabs';
import { Heading, Text } from '../Text';
import { States } from './States';

const FILES = [
  'Tabs.tsx',
  'Field.tsx',
  'Dialog.tsx',
  'Selector.tsx',
  'tokens.ts',
  'theme.css',
  'layers.ts',
  'popup.tsx',
  'notes/open questions.md',
];

export default function TabsGallery() {
  const [form, setForm] = useState<'task' | 'epic' | 'workspace'>('task');
  const [file, setFile] = useState(FILES[0]);
  return (
    <>
      <States states={['rest', 'hover', 'focus', 'pressed']}>
        {(state) => (
          <Tabs value="task" onChange={() => {}}>
            <TabList label={`Kind, ${state}`}>
              <Tab value="task">Task</Tab>
              <Tab value="epic">Epic</Tab>
            </TabList>
            <TabPanel value="task" />
          </Tabs>
        )}
      </States>
      <Heading level={3}>With panels</Heading>
      <Tabs value={form} onChange={setForm}>
        <TabList label="What to create" divided>
          <Tab value="task">Task</Tab>
          <Tab value="epic" end={<Text variant="supporting">2</Text>}>
            Epic
          </Tab>
          <Tab value="workspace" end={<StateDot shape="attention" label="Needs you" />}>
            Workspace
          </Tab>
        </TabList>
        {(['task', 'epic', 'workspace'] as const).map((value) => (
          <TabPanel key={value} value={value} className="py-3">
            {`The form for a new ${value}.`}
          </TabPanel>
        ))}
      </Tabs>
      <Heading level={3}>Disabled, and without an open one</Heading>
      <Tabs value={null} onChange={() => {}}>
        <TabList label="Report">
          <Tab value="diff" disabled>
            Diff
          </Tab>
          <Tab value="summary">Summary</Tab>
          <Tab value="log" disabled>
            Log
          </Tab>
          <Tab value="files">Files</Tab>
        </TabList>
      </Tabs>
      <Heading level={3}>Small, and more than fit</Heading>
      <Tabs value={file} onChange={setFile} className="max-w-md">
        <TabList label="Open files">
          {FILES.map((name) => (
            <Tab key={name} value={name} size="sm" icon={<FileText />}>
              {name}
            </Tab>
          ))}
        </TabList>
        <TabPanel value={file} className="py-3">
          {file}
        </TabPanel>
      </Tabs>
    </>
  );
}
