import type { ReactNode, Ref } from 'react';
import type { Answer } from '../generated/protocol';
import { BaseButton } from './Button';
import { ListRow } from './ListRow';
import { answerChoice, decide, permissionTitle, type Permission, type Questions } from './requestAnswers';
import { Text } from './Text';

interface Props {
  ref?: Ref<HTMLLIElement>;
  logo: ReactNode;
  title: string;
  context: string;
  age?: string;
  message?: string | null;
  output?: string[];
  request?: Permission | Questions;
  more?: number;
  onAnswer?: (answer: Answer) => void;
  onOpen: () => void;
}

/** Budget the whole request, including explanations. Nothing actionable is clamped. */
function simpleChoice(request: Permission | Questions) {
  let text: string;
  let choices: { label: string; description: string | null; answer: Answer }[];
  if (request.kind === 'permission') {
    text = [permissionTitle(request), request.detail].filter(Boolean).join('\n');
    choices = request.options.map(({ id, label }) => ({ label, description: null, answer: decide(id) }));
  } else {
    const [question] = request.questions;
    if (request.questions.length !== 1 || question.multi_select) return null;
    text = [question.header, question.question].filter(Boolean).join('\n');
    choices = question.options.map(({ label, description }) => ({
      label,
      description,
      answer: answerChoice(question.id, label),
    }));
  }
  if (!choices.length || choices.length > 4 || choices.some(({ label }) => !label.trim() || label.length > 40))
    return null;
  const whole = [text, ...choices.flatMap(({ label, description }) => [label, description])].filter(Boolean).join(' ');
  if (!text.trim() || whole.length > 140 || whole.split('\n').length > 3) return null;
  return { text, choices };
}

export function AgentRow({ ref, logo, title, context, age, message, output, request, more, onAnswer, onOpen }: Props) {
  const choice = request && simpleChoice(request);
  const preview = request?.kind === 'permission' ? request.title : request?.questions[0]?.question;
  return (
    <ListRow
      ref={ref}
      wrap
      align="start"
      media={logo}
      title={
        <span className="flex items-baseline justify-between gap-1">
          <Text weight="medium" className="min-w-0 wrap-anywhere">
            {title}
          </Text>
          {age && (
            <Text variant="supporting" tabular className="shrink-0">
              {age}
            </Text>
          )}
        </span>
      }
      description={
        <span className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
          <span>
            {context}
            {!!more && ` · ${more} more after this`}
          </span>
          {choice ? (
            <Text className="whitespace-pre-wrap">{choice.text}</Text>
          ) : output ? (
            <Text
              aria-hidden
              variant="supporting"
              mono
              className="mt-1 block h-[3lh] overflow-hidden rounded-sm bg-body px-2 whitespace-pre"
            >
              {output.map((line, i) => (
                <span key={i} className="line-clamp-1 text-ellipsis">
                  {line}
                </span>
              ))}
            </Text>
          ) : (
            (preview || message) && (
              <Text variant="inherit" lines={2}>
                {preview || message}
              </Text>
            )
          )}
        </span>
      }
      actions={
        choice && (
          <div className="flex min-w-0 flex-wrap gap-1">
            {choice.choices.map(({ label, description, answer }, i) => (
              <BaseButton
                key={i}
                className="min-h-11 min-w-11 py-1 whitespace-pre-wrap"
                variant="secondary"
                disabled={!onAnswer}
                onKeyDown={(event) => {
                  // Space activates on release, when the wait may already be over.
                  if ((!onAnswer || event.repeat) && (event.key === ' ' || event.key === 'Enter'))
                    event.preventDefault();
                }}
                onClick={() => onAnswer?.(answer)}
              >
                <span className="flex min-w-0 flex-col wrap-anywhere">
                  {label}
                  {description && (
                    <Text variant="supporting" color="inherit">
                      {description}
                    </Text>
                  )}
                </span>
              </BaseButton>
            ))}
          </div>
        )
      }
      onClick={onOpen}
    />
  );
}
