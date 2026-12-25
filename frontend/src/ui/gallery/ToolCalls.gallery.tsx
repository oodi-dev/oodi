import { useState } from 'react';
import { CodeBlock } from '../Code';
import { Message } from '../Message';
import { Text } from '../Text';
import { ToolCalls, type ToolCall } from '../ToolCalls';
import { States } from './States';

const edit: ToolCall = {
  key: 'edit',
  name: 'Edit',
  status: 'done',
  additions: 2,
  deletions: 1,
  paths: [{ path: 'src/owner.rs', line: 12 }],
  detail: <CodeBlock size="sm" diff title="src/owner.rs" code={'-name: String,\n+id: u32,\n+name: String,'} />,
};
const run: ToolCall = {
  key: 'run',
  name: 'Run',
  status: 'running',
  target: 'just verify design-system',
  additions: 0,
  deletions: 0,
  paths: [],
  detail: <CodeBlock size="sm" wrap copy={false} code="just verify design-system" />,
};

export default function Calls() {
  const [path, setPath] = useState('');
  const openPath = (file: string) => setPath(file);
  return (
    <>
      <Message kind="tools">
        <ToolCalls
          calls={[
            edit,
            run,
            { ...run, key: 'failed', status: 'error', error: 'Build failed' },
            { ...run, key: 'wait', status: 'pending' },
          ]}
          openPath={openPath}
        />
      </Message>
      <Text>{path}</Text>
      <Text as="p">Phones have no editor to open a file in, so its name is text.</Text>
      <ToolCalls calls={[edit]} />
      <States states={['rest', 'hover', 'focus', 'pressed']}>
        {() => <ToolCalls calls={[edit]} openPath={openPath} />}
      </States>
    </>
  );
}
