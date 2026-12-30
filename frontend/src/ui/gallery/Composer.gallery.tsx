import { ArrowUp, Mic, Square } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button, IconButton } from '../Button';
import { Composer, ComposerStatus, type SuggestionSource } from '../Composer';
import { KeyCap } from '../KeyCap';
import { Text } from '../Text';
import { States } from './States';

const COMMANDS = ['review', 'compact', 'clear', 'model', 'help', 'init', 'cost', 'export', 'permissions', 'status'];
const FILES = [
  'docs/engineering/chat.md',
  'frontend/src/ui/Composer.tsx',
  'frontend/src/components/a-folder-with-a-long-name/another-one/ChatComposer.tsx',
];
const items = (names: string[], query: string, prefix = '') =>
  names.filter((name) => name.includes(query)).map((name) => ({ id: name, label: prefix + name }));

const send = (disabled: boolean) => (
  <IconButton icon={<ArrowUp />} label="Send" variant="primary" disabled={disabled} />
);
const noop = () => {};

export default function Composers() {
  const [answer, setAnswer] = useState('');
  const [text, setText] = useState('');
  const [sent, setSent] = useState<string[]>([]);
  const [draft, setDraft] = useState('Fix the flaky test.\nThen run all of them.');
  const [long, setLong] = useState(Array.from({ length: 12 }, (_, i) => `Step ${i + 1}`).join('\n'));
  const suggestions = useMemo<SuggestionSource[]>(
    () => [
      { character: '/', label: 'Commands', find: (query) => items(COMMANDS, query, '/') },
      {
        character: '@',
        label: 'Files',
        search: (query) => new Promise((resolve) => setTimeout(resolve, 300, items(FILES, query))),
      },
    ],
    [],
  );
  return (
    <>
      <Text>Type / for commands, or @c for files. Up brings back what was sent.</Text>
      <Composer
        label="Message"
        value={text}
        onChange={setText}
        placeholder="Message the agent…"
        suggestions={suggestions}
        history={sent}
        onSubmit={() => {
          if (text) setSent([...sent, text]);
          setText('');
        }}
        actions={send(!text)}
      />
      <Text>Text alone, with the buttons outside</Text>
      <Composer
        label="Answer Codex"
        value={answer}
        onChange={setAnswer}
        placeholder="Answer Codex"
        shortPlaceholder="Answer"
        suggestions={suggestions}
        onSubmit={noop}
        actions={null}
      />
      <States states={['rest', 'focus', 'disabled']}>
        {(state) => (
          <Composer
            label={`Draft, ${state}`}
            value={draft}
            onChange={setDraft}
            placeholder="Message the agent…"
            suggestions={suggestions}
            disabled={state === 'disabled'}
            onSubmit={noop}
            actions={send(state === 'disabled')}
          />
        )}
      </States>
      <Composer
        label="A guess at the text"
        value=""
        onChange={noop}
        placeholder="Run the tests"
        ghost
        suggestions={suggestions}
        onSubmit={noop}
        actions={
          <>
            <KeyCap keys="tab" />
            {send(true)}
          </>
        }
      />
      <Composer
        label="During a turn, with attachments and dictation"
        value={long}
        onChange={setLong}
        placeholder="Steer the turn…"
        suggestions={suggestions}
        onSubmit={noop}
        attachments={<Text>screenshot.png</Text>}
        note={
          <Text variant="supporting" className="px-1">
            Listening…
          </Text>
        }
        actions={
          <>
            <Button>Send now</Button>
            <IconButton icon={<Mic />} label="Stop dictation" variant="secondary" />
            <IconButton icon={<Square />} label="Stop" variant="secondary" />
            {send(false)}
          </>
        }
      />
      <ComposerStatus shown message="Press Ctrl+C again to close" />
      <ComposerStatus shown error message="Couldn’t close the pane" />
    </>
  );
}
