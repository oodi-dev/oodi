import { useRef, useState } from 'react';
import type { Answer, Question } from '../../generated/protocol';
import { Button } from '../Button';
import { RequestCard } from '../RequestCard';
import { Heading, Text } from '../Text';

const color: Question = {
  id: 'color',
  header: 'Background',
  question: 'Which color?',
  multi_select: false,
  options: [
    { label: 'Amber', description: 'Use the warm palette' },
    { label: 'Blue', description: null },
  ],
};
const checks: Question = {
  // A field from an agent can share a name with an Object property.
  id: 'constructor',
  header: null,
  question: 'Which checks should I run?',
  multi_select: true,
  options: [
    { label: 'Lint', description: null },
    { label: 'Browser tests', description: null },
  ],
};

export default function Requests() {
  const writeIn = useRef<() => Answer | null>(null);
  const [answer, setAnswer] = useState<Answer>();
  return (
    <>
      <Heading level={3}>Permission</Heading>
      <RequestCard
        canExplainDenial
        request={{
          kind: 'permission',
          title: 'Run git status --short',
          detail: 'Check the working tree before editing.',
          options: [
            { id: 'allow', label: 'Allow once', kind: 'allow_once' },
            { id: 'always', label: 'Always allow', kind: 'allow_always' },
            { id: 'deny', label: 'Deny', kind: 'reject_once' },
          ],
        }}
        onAnswer={setAnswer}
      />
      <Heading level={3}>One question</Heading>
      <RequestCard request={{ kind: 'question', questions: [color] }} onAnswer={setAnswer} />
      <Heading level={3}>Several questions</Heading>
      <RequestCard
        request={{
          kind: 'question',
          questions: [
            checks,
            color,
            { id: 'note', question: 'What should the report say?', header: null, options: [], multi_select: false },
          ],
        }}
        onAnswer={setAnswer}
      />
      <Heading level={3}>Write-in from a composer</Heading>
      <RequestCard
        writeIn={{ read: writeIn, text: 'Also run unit tests' }}
        request={{ kind: 'question', questions: [checks] }}
        onAnswer={setAnswer}
      />
      <Button onClick={() => setAnswer(writeIn.current?.() ?? undefined)}>Send “Also run unit tests”</Button>
      <Heading level={3}>Reconnecting</Heading>
      <RequestCard disabled request={{ kind: 'question', questions: [checks] }} onAnswer={setAnswer} />
      <Text role="status" className="wrap-anywhere">
        {answer ? JSON.stringify(answer) : 'Waiting for an answer'}
      </Text>
    </>
  );
}
