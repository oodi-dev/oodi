import { Bot } from 'lucide-react';
import { useState } from 'react';
import { AgentRow } from '../AgentRow';
import { List } from '../ListRow';
import { Text } from '../Text';

export default function AgentRows() {
  const [last, setLast] = useState('Choose an agent or answer a request');
  const row = {
    title: 'Check the notification settings',
    context: 'T12 · Codex',
    age: '2m',
    logo: <Bot aria-hidden className="size-5" />,
    onOpen: () => setLast('Opened the agent'),
    onAnswer: (answer: unknown) => setLast(JSON.stringify(answer)),
  };
  return (
    <div className="max-w-xs">
      <List divided aria-label="Agents">
        <AgentRow
          {...row}
          request={{
            kind: 'permission',
            title: 'Run checks?',
            detail: 'cargo test',
            options: [
              { id: 'allow', label: 'Allow', kind: 'allow_once' },
              { id: 'deny', label: 'Deny', kind: 'reject_once' },
            ],
          }}
        />
        <AgentRow
          {...row}
          more={1}
          onAnswer={undefined}
          request={{
            kind: 'question',
            questions: [
              {
                id: 'color',
                header: 'Background',
                question: 'Which color?',
                multi_select: false,
                options: [
                  { label: 'Amber', description: 'Warm' },
                  { label: 'Blue', description: null },
                ],
              },
            ],
          }}
        />
        <AgentRow
          {...row}
          title="Codex in homelab"
          context="main · Pane 1"
          output={['Checking files', 'Building components', 'Running tests']}
        />
        <AgentRow {...row} message="All tests passed." />
      </List>
      <Text role="status" className="wrap-anywhere">
        {last}
      </Text>
    </div>
  );
}
