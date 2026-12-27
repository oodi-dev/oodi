import { cva } from 'class-variance-authority';
import { useState, type ReactNode } from 'react';
import { BaseButton, Button } from './Button';
import { cardFrame } from './Card';
import { TextArea } from './Field';
import { StateDot } from './StateDot';
import { Text } from './Text';

type Kind = 'warning' | 'question' | 'error';

/** A card in a phone's page, with all of it in view. */
export const pageCard = cva([cardFrame, 'flex flex-col gap-3 p-3 wrap-anywhere'], {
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
  variant?: 'primary' | 'secondary' | 'ghost';
  loading?: boolean;
  onClick: () => void;
}

/** Each choice in full, one below the other. */
export function Choices({ kind, choices, disabled }: { kind: Kind; choices: Choice[]; disabled: boolean }) {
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
  /** Such as why it didn't arrive. */
  note?: string | null;
  onSend: (text: string) => void;
}

/** **Answer in words**, which gives way to a field. */
export function Words({ kind, label, send, open: initial = false, disabled, note, onSend }: WordsProps) {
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
      {note && (
        <Text role="status" className={TINT[kind]}>
          {note}
        </Text>
      )}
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

/** One mark on the decision or failure, outside its command and choices. */
export function RequestTitle({ kind, title }: { kind: Kind; title: string }) {
  return (
    <Text weight="semibold" className="flex shrink-0 gap-1.5 whitespace-pre-wrap">
      {kind !== 'question' && (
        <span className="flex h-lh shrink-0 items-center">
          <StateDot shape={kind === 'error' ? 'error' : 'attention'} size="md" className="text-inherit" />
        </span>
      )}
      <span className="min-w-0">{title}</span>
    </Text>
  );
}

export function Head({
  kind,
  from,
  title,
  children,
}: {
  kind: Kind;
  from?: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className={`flex flex-col gap-1 ${TINT[kind]}`}>
      {from != null && <Text variant="supporting">{from}</Text>}
      <div data-request-text>
        <RequestTitle kind={kind} title={title} />
      </div>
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
  /** Offers **Answer in words**, whose text stays until the card goes. */
  onWords?: (text: string) => void;
  wordsDisabled?: boolean;
  wordsNote?: string | null;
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
  wordsDisabled = disabled,
  wordsNote,
}: ProblemCardProps) {
  const kind = failed ? 'error' : 'warning';
  return (
    <section aria-label={title} data-request-card className={pageCard({ kind })}>
      <Head kind={kind} from={from} title={title}>
        {children != null && <Text className="whitespace-pre-wrap">{children}</Text>}
      </Head>
      <Choices kind={kind} disabled={disabled} choices={choices} />
      {onWords && (
        <Words kind={kind} label="Your answer" send="Send" disabled={wordsDisabled} note={wordsNote} onSend={onWords} />
      )}
    </section>
  );
}
