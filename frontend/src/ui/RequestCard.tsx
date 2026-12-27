import { cva } from 'class-variance-authority';
import { useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import type { Answer } from '../generated/protocol';
import { BaseButton, Button } from './Button';
import { cardFrame } from './Card';
import { cn } from './cn';
import { TextInput } from './Field';
import { isComposing } from './keys';
import { RequestTitle } from './ProblemCard';
import { RequestPage } from './RequestPage';
import { SKIP, decide, useQuestionAnswers, type Permission, type Questions } from './requestAnswers';
import { Text } from './Text';

export interface WriteIn {
  text: string;
  read: Ref<() => Answer | null>;
  onInvalid?: (hint: string) => void;
}

interface RequestCardProps {
  request: Permission | Questions;
  disabled?: boolean;
  /** Only agents that accept a reason for denial. */
  canExplainDenial?: boolean;
  onAnswer: (answer: Answer) => void;
  /** A composer supplies the write-in for a single question or the last unanswered field. */
  writeIn?: WriteIn;
}

interface RequestCardOptions extends RequestCardProps {
  /** In a phone's page, which scrolls as a whole: all of the command and each choice in view. */
  page?: boolean;
  /** On a page, above it: who asks. */
  from?: ReactNode;
}

export function requestDetails(row: Permission | Questions) {
  if (row.kind === 'permission') return [row.title, row.detail].filter(Boolean).join('\n\n');
  return row.questions
    .map(({ header, question, options }) => {
      const choices = options.map(({ label, description }) => (description ? `${label} · ${description}` : label));
      return [header, question, ...choices].filter(Boolean).join('\n');
    })
    .join('\n\n');
}

const requestCard = cva(
  [cardFrame, 'flex min-h-0 max-w-full flex-col gap-1 overflow-y-auto overscroll-contain wrap-anywhere p-2'],
  { variants: { kind: { permission: 'bg-warning-muted', question: 'bg-accent-muted' } } },
);

/** Keep mounted and key by the occurrence of the request to preserve unfinished answers. */
export function RequestCard({ request, page, from, ...props }: RequestCardOptions) {
  if (page) return <RequestPage {...props} request={request} from={from} />;
  return (
    <div data-request-card className={requestCard({ kind: request.kind })}>
      {request.kind === 'permission' ? (
        <PermissionForm {...props} request={request} />
      ) : (
        <QuestionForm {...props} request={request} />
      )}
    </div>
  );
}

const action = 'compact-request:pointer-fine:min-h-6 pointer-coarse:min-h-11 pointer-coarse:min-w-11';

function choiceProps(primary: boolean) {
  return {
    variant: primary ? 'primary' : 'secondary',
    className: cn(
      action,
      'whitespace-normal py-0.5 focus-ring-inset compact-request:px-1 compact-request:type-supporting',
      primary && 'not-forced-colors:focus-visible:outline-current not-forced-colors:focus-visible:-outline-offset-3',
    ),
  } as const;
}

// Tint the text and buttons. The input has its own surface.
function PermissionForm({
  request: row,
  disabled,
  canExplainDenial,
  onAnswer,
}: RequestCardProps & { request: Permission }) {
  const [reason, setReason] = useState('');
  return (
    <>
      <div
        data-request-text
        className="flex min-h-lh flex-col gap-1 overflow-y-auto pointer-fine:overscroll-contain whitespace-pre-wrap on-tint text-on-warning-muted"
      >
        <RequestTitle kind="warning" title={row.title} />
        {row.detail && (
          <Text variant="supporting" className="whitespace-pre-wrap">
            {row.detail}
          </Text>
        )}
      </div>
      <div data-permission-actions className="flex flex-col gap-1 shrink-0">
        {canExplainDenial && row.options.some((option) => option.id === 'deny') && (
          <TextInput
            label="Reason for denying (optional)"
            hideLabel
            placeholder="Optional reason"
            size="sm"
            value={reason}
            onChange={setReason}
            disabled={disabled}
          />
        )}
        <div className="flex flex-wrap items-center gap-1 max-w-full on-tint text-on-warning-muted">
          {row.options.map((option, i) => (
            <BaseButton
              {...choiceProps(i === 0)}
              key={option.id}
              size="sm"
              disabled={disabled}
              onClick={() => onAnswer(decide(option.id, reason))}
            >
              {option.label}
            </BaseButton>
          ))}
        </div>
      </div>
    </>
  );
}

function QuestionForm({ request: row, disabled, onAnswer, writeIn }: RequestCardProps & { request: Questions }) {
  const { answered, complete, fields, pick, write, isPicked, written } = useQuestionAnswers(row.questions);
  const single = row.questions.length === 1 ? row.questions[0] : null;
  const text = writeIn?.text.trim();
  const missing = row.questions.filter((q) => !answered(q.id));
  const target = single ?? (missing.length === 1 ? missing[0] : null);
  const ready = text ? !!target : complete;
  const hint = missing.length
    ? 'Answer the other questions on the card, leaving one blank for this text.'
    : 'Clear the answer box or leave one question blank for it.';
  const read = () => {
    if (disabled) return null;
    if (!ready) {
      if (text) writeIn?.onInvalid?.(hint);
      return null;
    }
    return fields(text && target ? { id: target.id, text } : undefined);
  };
  useImperativeHandle(writeIn?.read, () => read);
  const submit = () => {
    const answer = read();
    if (answer) onAnswer(answer);
  };
  const inline = !!single && !!writeIn;
  const actions = (
    <div className={cn('flex flex-wrap gap-1 shrink-0 on-selected', inline && 'ms-auto')}>
      {(!single || single.multi_select || !!written(single.id)) && (
        <Button size="sm" className={action} variant="primary" disabled={disabled || !ready} onClick={() => submit()}>
          Answer
        </Button>
      )}
      <Button
        size="sm"
        className={action}
        variant={inline ? 'ghost' : 'secondary'}
        disabled={disabled}
        onClick={() => onAnswer(SKIP)}
      >
        Skip
      </Button>
    </div>
  );
  return (
    <>
      <div
        className={
          single
            ? 'contents'
            : 'flex min-h-control-sm flex-col gap-2 overflow-y-auto pointer-fine:overscroll-contain pointer-coarse:min-h-11'
        }
      >
        {row.questions.map((question) => (
          <div key={question.id} className={single ? 'contents' : 'flex flex-col gap-1 shrink-0'}>
            <div
              data-request-text={single ? '' : undefined}
              className="flex min-h-lh flex-col overflow-y-auto pointer-fine:overscroll-contain whitespace-pre-wrap on-selected"
            >
              {question.header && (
                <Text variant="supporting" data-question-header>
                  {question.header}
                </Text>
              )}
              <Text weight="semibold">{question.question}</Text>
            </div>
            <div
              className="contents"
              data-short-choices={
                !inline && single && question.options.length > 0 && question.options.length <= 2 ? '' : undefined
              }
            >
              <div className="flex min-h-6 flex-wrap items-center gap-1 overflow-y-auto pointer-fine:overscroll-contain on-selected empty:hidden pointer-coarse:min-h-11">
                {question.options.map((option) => (
                  <BaseButton
                    {...choiceProps(isPicked(question.id, option.label))}
                    aria-pressed={!single || question.multi_select ? isPicked(question.id, option.label) : undefined}
                    key={option.label}
                    size="sm"
                    tooltip={option.description ?? undefined}
                    disabled={disabled}
                    onClick={() =>
                      single && !question.multi_select
                        ? onAnswer(fields({ id: question.id, text: option.label }))
                        : pick(question, option.label)
                    }
                  >
                    {option.label}
                  </BaseButton>
                ))}
                {inline && actions}
              </div>
              {!inline && (
                <div className="flex flex-wrap items-center gap-1 shrink-0">
                  <div className="min-w-0 flex-auto basis-20">
                    <TextInput
                      label={question.options.length ? 'Other answer' : 'Your answer'}
                      hideLabel
                      placeholder={question.options.length ? 'Other…' : 'Your answer…'}
                      size="sm"
                      disabled={disabled}
                      value={written(question.id)}
                      onChange={(value) => write(question, value)}
                      onKeyDown={(event) => {
                        if (
                          event.key === 'Enter' &&
                          !isComposing(event.nativeEvent) &&
                          single &&
                          answered(question.id)
                        ) {
                          event.preventDefault();
                          submit();
                        }
                      }}
                    />
                  </div>
                  {single && actions}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      {!single && text && !missing.length && (
        <Text variant="supporting" className="on-selected">
          {hint}
        </Text>
      )}
      {!single && actions}
    </>
  );
}
