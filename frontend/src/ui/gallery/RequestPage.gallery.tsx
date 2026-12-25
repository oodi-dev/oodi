import { useState } from 'react';
import type { Answer } from '../../generated/protocol';
import { ProblemCard, RequestPage } from '../RequestPage';
import { Heading, Text } from '../Text';

const command =
  'for name in "$@"; do\n  curl --fail --silent "https://example.com/releases/$name" --output "/tmp/$name"\ndone';

export default function RequestPages() {
  const [answer, setAnswer] = useState<Answer | string>();
  return (
    <div className="grid max-w-md gap-4">
      <Heading level={3}>Permission</Heading>
      <RequestPage
        from="Claude Code, Implementer"
        canExplainDenial
        request={{
          kind: 'permission',
          title: 'Bash',
          detail: command,
          options: [
            { id: 'allow', label: 'Allow once', kind: 'allow_once' },
            { id: 'always', label: 'Always allow curl', kind: 'allow_always' },
            { id: 'deny', label: 'Deny', kind: 'reject_once' },
          ],
        }}
        onAnswer={setAnswer}
      />
      <Heading level={3}>One question</Heading>
      <RequestPage
        request={{
          kind: 'question',
          questions: [
            {
              id: 'scope',
              header: 'Scope',
              question: 'Which screens should the first release have?',
              options: [
                { label: 'All of them', description: 'Two weeks later, but nothing to explain.' },
                { label: 'Overview and tasks', description: 'The rest follows.' },
              ],
              multi_select: false,
            },
          ],
        }}
        onAnswer={setAnswer}
      />
      <Heading level={3}>Several questions, disabled</Heading>
      <RequestPage
        disabled
        request={{
          kind: 'question',
          questions: [
            {
              id: 'checks',
              header: null,
              question: 'Which checks should run?',
              options: [
                { label: 'Unit', description: null },
                { label: 'Browser', description: null },
              ],
              multi_select: true,
            },
            { id: 'name', header: null, question: 'What is it called?', options: [], multi_select: false },
          ],
        }}
        onAnswer={setAnswer}
      />
      <Heading level={3}>A failure and a stop</Heading>
      <ProblemCard
        failed
        title="Checks failed on the pull request"
        choices={[{ label: 'Fix checks', variant: 'primary', onClick: () => setAnswer('Fix checks') }]}
      >
        test-browser (webkit) failed
      </ProblemCard>
      <ProblemCard
        title="The agent stopped without reporting"
        choices={[{ label: 'Remind to report', variant: 'primary', onClick: () => setAnswer('Remind') }]}
        onWords={setAnswer}
      />
      <Text role="status" className="wrap-anywhere">
        {answer && JSON.stringify(answer)}
      </Text>
    </div>
  );
}
