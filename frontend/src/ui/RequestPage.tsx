import { cva } from 'class-variance-authority';
import { useState, type ComponentProps, type ReactNode } from 'react';
import type { Answer, Question } from '../generated/protocol';
import { BaseButton, Button } from './Button';
import { cardFrame } from './Card';
import { TextArea } from './Field';
import type { RequestCard } from './RequestCard';
import { Text } from './Text';

type Request = ComponentProps<typeof RequestCard>['request'];
type Kind = 'warning' | 'question' | 'error';

const card = cva([cardFrame, 'flex flex-col gap-3 p-3 wrap-anywhere'], {
  variants: { kind: { warning: 'bg-warning-muted', question: 'bg-accent-muted', error: 'bg-error-muted' } },
});
// Not around a field, which has its own surface.
const TINT: Record<Kind, string> = {
  warning: 'on-tint text-on-warning-muted',
  question: 'on-selected',
  error: 'on-tint text-on-error-muted',
};

interface Choice {
  label: string;
  description?: string | null;
  /** Of several that apply at once, or before sending. */
  pressed?: boolean;
  variant?: 'primary' | 'secondary';
  loading?: boolean;
  onClick: () => void;
}

/** Each choice in full, one below the other. */
function Choices({ kind, choices, disabled }: { kind: Kind; choices: Choice[]; disabled: boolean }) {
  return (
    <div className={`flex flex-col gap-2 empty:hidden ${TINT[kind]}`}>
      {choices.map(({ label, description, pressed, variant = 'secondary', loading, onClick }) => (
        <BaseButton
          key={label}
          variant={pressed ? 'primary' : variant}
          aria-pressed={pressed}
          loading={loading}
          disabled={disabled}
          className="min-h-11 w-full justify-start py-2 text-start whitespace-normal"
          onClick={onClick}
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
  );
}

interface WordsProps {
  kind: Kind;
  /** What the text is, such as an answer or what to do instead. */
  label: string;
  send: string;
  open?: boolean;
  disabled: boolean;
  onSend: (text: string) => void;
}

/** **Answer in words**, which gives way to a field. */
function Words({ kind, label, send, open: initial = false, disabled, onSend }: WordsProps) {
  const [open, setOpen] = useState(initial);
  const [text, setText] = useState('');
  if (!open)
    return (
      <Choices kind={kind} disabled={disabled} choices={[{ label: 'Answer in words', onClick: () => setOpen(true) }]} />
    );
  return (
    <div className="flex flex-col gap-2">
      <TextArea
        label={label}
        hideLabel
        placeholder={label}
        rows={3}
        grow
        autoFocus={!initial}
        value={text}
        onChange={setText}
      />
      <Button
        variant="primary"
        className="min-h-11 min-w-24 self-end"
        disabled={disabled || !text.trim()}
        onClick={() => onSend(text.trim())}
      >
        {send}
      </Button>
    </div>
  );
}

export interface RequestPageProps {
  request: Request;
  /** While it can't be answered, or an answer is on its way. */
  disabled?: boolean;
  /** Only agents that accept a reason for denial. */
  canExplainDenial?: boolean;
  onAnswer: (answer: Answer) => void;
  /** Above it: who asks. */
  from?: ReactNode;
}

/**
 * A `RequestCard` in a phone's page, which scrolls as a whole: the command and each choice in full. Key it by the
 * request.
 */
export function RequestPage({ request, ...props }: RequestPageProps) {
  return request.kind === 'permission' ? (
    <PermissionPage {...props} request={request} />
  ) : (
    <QuestionPage {...props} request={request} />
  );
}

function PermissionPage({
  request,
  disabled = false,
  canExplainDenial,
  onAnswer,
  from,
}: RequestPageProps & { request: Extract<Request, { kind: 'permission' }> }) {
  // Agents repeat the first line of a longer command in the title.
  const [tool, ...start] = request.title.split(': ');
  const repeats = start.length > 0 && !!request.detail?.startsWith(start.join(': '));
  const answer = (id: string, text: string | null = null) => onAnswer({ option_id: id, text, answers: {} });
  return (
    <section aria-label="Permission" data-request-card className={card({ kind: 'warning' })}>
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
          onClick: () => answer(id),
        }))}
      />
      {canExplainDenial && request.options.some(({ id }) => id === 'deny') && (
        <Words
          kind="warning"
          label="What to do instead"
          send="Deny and send"
          disabled={disabled}
          onSend={(text) => answer('deny', text)}
        />
      )}
    </section>
  );
}

function QuestionPage({
  request: { questions },
  disabled = false,
  onAnswer,
  from,
}: RequestPageProps & { request: Extract<Request, { kind: 'question' }> }) {
  // IDs can be arbitrary form field names, including Object properties.
  const [picked, setPicked] = useState(() => new Map<string, string[]>());
  const [written, setWritten] = useState(() => new Map<string, string>());
  const single = questions.length === 1 && !questions[0].multi_select;
  const send = (texts: Map<string, string>, picks = picked) =>
    onAnswer({
      option_id: null,
      text: null,
      answers: Object.fromEntries(
        questions.map(({ id, multi_select }) => [
          id,
          texts.get(id)?.trim() || (multi_select ? '' : (picks.get(id)?.[0] ?? '')),
        ]),
      ),
      selections: Object.fromEntries(
        questions.filter((question) => question.multi_select).map(({ id }) => [id, picks.get(id) ?? []]),
      ),
    });
  const pick = ({ id, multi_select }: Question, label: string) => {
    const prior = picked.get(id) ?? [];
    const next = !multi_select
      ? [label]
      : prior.includes(label)
        ? prior.filter((value) => value !== label)
        : [...prior, label];
    const picks = new Map(picked).set(id, next);
    if (single) return send(written, picks);
    setPicked(picks);
    if (!multi_select) setWritten(new Map(written).set(id, ''));
  };
  return (
    <section aria-label="Question" data-request-card className={card({ kind: 'question' })}>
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
                pressed: single ? undefined : !!picked.get(id)?.includes(label),
                onClick: () => pick(question, label),
              }))}
            />
            {single ? (
              <Words
                kind="question"
                label="Your answer"
                send="Send"
                open={!options.length}
                disabled={disabled}
                onSend={(text) => send(new Map([[id, text]]))}
              />
            ) : (
              <TextArea
                label={options.length ? 'Or in words' : 'Your answer'}
                rows={2}
                grow
                value={written.get(id) ?? ''}
                onChange={(value) => {
                  setWritten(new Map(written).set(id, value));
                  if (!question.multi_select && value) setPicked(new Map(picked).set(id, []));
                }}
              />
            )}
          </div>
        );
      })}
      {!single && (
        <Button
          variant="primary"
          className="min-h-11 min-w-24 self-end"
          disabled={disabled || questions.some(({ id }) => !written.get(id)?.trim() && !picked.get(id)?.length)}
          onClick={() => send(written)}
        >
          Send answers
        </Button>
      )}
    </section>
  );
}

function Head({ kind, from, title, children }: { kind: Kind; from?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className={`flex flex-col gap-1 ${TINT[kind]}`}>
      {from != null && <Text variant="supporting">{from}</Text>}
      <Text weight="semibold" className="whitespace-pre-wrap" data-request-text>
        {title}
      </Text>
      {children}
    </div>
  );
}

export interface ProblemCardProps {
  title: string;
  children?: ReactNode;
  /** It failed, rather than waits. */
  failed?: boolean;
  from?: ReactNode;
  choices: Choice[];
  disabled?: boolean;
  /** Offers **Answer in words**. */
  onWords?: (text: string) => void;
}

/** What stopped, and what to do about it, as a request that oodi makes rather than an agent. */
export function ProblemCard({
  title,
  children,
  failed = false,
  from,
  choices,
  disabled = false,
  onWords,
}: ProblemCardProps) {
  const kind = failed ? 'error' : 'warning';
  return (
    <section aria-label={title} data-request-card className={card({ kind })}>
      <Head kind={kind} from={from} title={title}>
        {children != null && <Text className="whitespace-pre-wrap">{children}</Text>}
      </Head>
      <Choices kind={kind} disabled={disabled} choices={choices} />
      {onWords && <Words kind={kind} label="Your answer" send="Send" disabled={disabled} onSend={onWords} />}
    </section>
  );
}
