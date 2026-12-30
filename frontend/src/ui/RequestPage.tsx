import type { ReactNode } from 'react';
import type { Answer } from '../generated/protocol';
import { Button } from './Button';
import { TextArea } from './Field';
import { Choices, Head, Words, pageCard } from './ProblemCard';
import { SKIP, answerChoice, decide, useQuestionAnswers, type Permission, type Questions } from './requestAnswers';
import { Text } from './Text';

interface Props<Request> {
  request: Request;
  disabled?: boolean;
  canExplainDenial?: boolean;
  onAnswer: (answer: Answer) => void;
  from?: ReactNode;
}

/** `RequestCard` with `page`. */
export function RequestPage({ request, ...props }: Props<Permission | Questions>) {
  return request.kind === 'permission' ? (
    <PermissionPage {...props} request={request} />
  ) : (
    <QuestionPage {...props} request={request} />
  );
}

function PermissionPage({ request, disabled = false, canExplainDenial, onAnswer, from }: Props<Permission>) {
  // Agents repeat the first line of a longer command in the title.
  const [tool, ...start] = request.title.split(': ');
  const repeats = start.length > 0 && !!request.detail?.startsWith(start.join(': '));
  return (
    <section aria-label="Permission" data-request-card className={pageCard({ kind: 'warning' })}>
      <Head kind="warning" from={from} title={repeats ? tool : request.title}>
        {request.detail && (
          <Text as="div" variant="code" className="whitespace-pre-wrap" data-request-detail>
            {request.detail}
          </Text>
        )}
      </Head>
      <Choices
        kind="warning"
        disabled={disabled}
        choices={request.options.map(({ id, label }, i) => ({
          label,
          variant: i ? 'secondary' : 'primary',
          onClick: () => onAnswer(decide(id)),
        }))}
      />
      {canExplainDenial && request.options.some(({ id }) => id === 'deny') && (
        <Words
          kind="warning"
          label="What to do instead"
          send="Deny and send"
          disabled={disabled}
          onSend={(text) => onAnswer(decide('deny', text))}
        />
      )}
    </section>
  );
}

function QuestionPage({ request: { questions }, disabled = false, onAnswer, from }: Props<Questions>) {
  const { complete, fields, pick, write, isPicked, written } = useQuestionAnswers(questions);
  // Its choices answer at once.
  const single = questions.length === 1 && !questions[0].multi_select;
  return (
    <section aria-label="Question" data-request-card className={pageCard({ kind: 'question' })}>
      {questions.map((question, i) => {
        const { id, header, options } = question;
        return (
          <div key={id} className="flex flex-col gap-3">
            <Head kind="question" from={i ? undefined : from} title={question.question}>
              {header && <Text variant="supporting">{header}</Text>}
            </Head>
            <Choices
              kind="question"
              disabled={disabled}
              choices={options.map(({ label, description }) => ({
                label,
                description,
                pressed: single ? undefined : isPicked(id, label),
                onClick: () => (single ? onAnswer(answerChoice(id, label)) : pick(question, label)),
              }))}
            />
            {single ? (
              <Words
                kind="question"
                label="Your answer"
                send="Send"
                open={!options.length}
                disabled={disabled}
                onSend={(text) => onAnswer(fields({ id, text }))}
              />
            ) : (
              <TextArea
                label={options.length ? 'Or in words' : 'Your answer'}
                rows={2}
                grow
                value={written(id)}
                onChange={(value) => write(question, value)}
              />
            )}
          </div>
        );
      })}
      {!single && (
        <Button
          variant="primary"
          className="min-h-11 w-full"
          disabled={disabled || !complete}
          onClick={() => onAnswer(fields())}
        >
          Send answers
        </Button>
      )}
      <Choices
        kind="question"
        disabled={disabled}
        choices={[{ label: 'Skip', variant: 'ghost', onClick: () => onAnswer(SKIP) }]}
      />
    </section>
  );
}
