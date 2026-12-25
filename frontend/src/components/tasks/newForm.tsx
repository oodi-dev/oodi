import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { isSubmitChord } from '../../lib/submitChord';
import { dismissNotification } from '../../lib/notifications';
import { FORM_LABELS, type NewKind } from '../../lib/newItem';
import { useStore } from '../../state/store';
import { Banner } from '../../ui/Banner';
import { Button } from '../../ui/Button';
import { KeyCap } from '../../ui/KeyCap';
import { Text } from '../../ui/Text';
import {
  choosePreset,
  editForm,
  isUnfinished,
  reopenForm,
  startForm,
  submittedForm,
  type FormRules,
} from '../../lib/keptForm';

/** What the New dialog gives each of its forms. */
export interface NewFormProps {
  isOpen: boolean;
  /** Numbers the dialog's openings: on each, an untouched form starts over and an unfinished one stays. */
  opening?: number;
  /** The form is shown, so it takes focus as the dialog opens. */
  isActive: boolean;
  /** The dialog opened for this form, so its preset counts even if the form is unfinished. */
  isRequested?: boolean;
  /** Asks before running `discard`, which resets the form. Without it, the form keeps nothing between openings. */
  onDiscard?: (discard: () => void) => void;
  /** A submission is under way, which keeps the dialog open. */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * A form's values, kept in memory while unfinished: private to this browser
 * tab, and gone on a reload or sign-out. `rootRef` goes on the form, whose
 * first field is marked `data-first-field`.
 */
export function useKeptForm<V, P>({
  isOpen,
  opening = 0,
  isActive,
  isRequested = true,
  onDiscard,
  held = false,
  preset,
  defaults,
  rules,
}: Omit<NewFormProps, 'onBusyChange'> & {
  /** A submission is pending or failed, so its values stay even if they are the defaults. */
  held?: boolean;
  /** What the entry point sets, if anything. */
  preset: P | null;
  /** The values it starts from, with the preset. */
  defaults: () => V;
  /** Constant. */
  rules: FormRules<V, P>;
}) {
  const [form, setForm] = useState(() => startForm(defaults(), preset));
  const rootRef = useRef<HTMLDivElement>(null);
  const fresh = useRef(() => startForm(defaults(), preset));
  const shown = useRef<number | null>(null);
  const focusFirst = useCallback(() => {
    requestAnimationFrame(() => {
      const root = rootRef.current;
      const first =
        root?.querySelector<HTMLElement>('[data-preset-conflict] button') ??
        root?.querySelector<HTMLElement>('[data-first-field] input');
      first?.focus();
    });
  }, []);
  // Before paint, so the dialog never shows values it's about to replace.
  useLayoutEffect(() => {
    fresh.current = () => startForm(defaults(), preset);
    const next = isOpen ? opening : null;
    if (next === shown.current) return;
    shown.current = next;
    if (next === null) return;
    const started = fresh.current();
    setForm((prev) => (onDiscard ? reopenForm(prev, started, isRequested ? preset : null, rules, held) : started));
    if (isActive) focusFirst();
  });
  const edit = useCallback((change: (values: V) => V) => setForm((prev) => editForm(prev, change, rules)), [rules]);
  return {
    values: form.values,
    /** Changes identity only when the form starts over. */
    baseline: form.baseline,
    /** The preset its values came from. */
    source: form.source,
    /** The preset the user has to decide about before submitting. */
    pending: form.pending,
    unfinished: held || isUnfinished(form, rules),
    rootRef,
    focusFirst,
    edit,
    update: useCallback((change: Partial<V>) => edit((values) => ({ ...values, ...change })), [edit]),
    choose: (use: boolean) => {
      setForm((prev) => choosePreset(prev, use, rules));
      focusFirst();
    },
    discard: () => {
      setForm(fresh.current());
      focusFirst();
    },
    /** `submitted` was created or saved; edits made since stay. */
    done: (submitted: V) => {
      const started = fresh.current();
      setForm((prev) => submittedForm(prev, submitted, started, rules));
    },
  };
}

/** The `ref` of a form's error, which can come up below the fold. Clear the error on submit, so the next one is new. */
export function revealError(banner: HTMLDivElement | null) {
  banner?.scrollIntoView({ block: 'nearest' });
}

/**
 * Tells the user that a New form's submission failed while the form was out of
 * view. Chosen as the reply arrives: a visible form has its inline error only,
 * also under another dialog. Notifications name the form, never its input or
 * the server's answer.
 */
export function useFailureNotice(kind: NewKind, { isOpen, isActive, onDiscard }: NewFormProps) {
  const id = `new-${kind}-failed`;
  // Drafts and promoted workspaces share the task form, but not its notification.
  const kept = !!onDiscard;
  const visible = isOpen && isActive;
  /** Null once unmounted: signed out, or in as someone else. */
  const shown = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    shown.current = visible;
    return () => {
      shown.current = null;
    };
  }, [visible]);
  // Back at the form, its inline error takes over.
  useEffect(() => {
    if (kept && visible) dismissNotification(id);
  }, [kept, visible, id]);
  useEffect(() => (kept ? () => dismissNotification(id) : undefined), [kept, id]);
  return {
    /** Whether the member who submitted the form is still here to be told. */
    isCurrent: useCallback(() => shown.current !== null, []),
    /** `action` is what failed, such as "create the task". Unanswered, it may still have happened. */
    notify: useCallback(
      (action: { verb: string; doing: string }, unanswered: boolean) => {
        if (!kept || shown.current !== false) return;
        const back = `the ${FORM_LABELS[kind]} form in New`;
        useStore
          .getState()
          .showToast(unanswered ? `No answer about ${action.doing}` : `Couldn't ${action.verb}`, 'error', {
            id,
            body: unanswered
              ? `It may still have gone through. Check before trying again from ${back}. Your input is still there.`
              : `Go back to ${back} to see why and try again. Your input is still there.`,
          });
      },
      [kept, id, kind],
    ),
  };
}

/** Asks which destination an unfinished form is for, when it reopens where a new one would get another. */
export function PresetConflict({
  title,
  description,
  keep,
  use,
  onChoose,
}: {
  title: string;
  description: string;
  keep: string;
  use: string;
  onChoose: (use: boolean) => void;
}) {
  return (
    <Banner
      role="group"
      aria-label={`${title} ${description}`}
      data-preset-conflict
      status="warning"
      title={title}
      actions={
        <>
          <Button size="sm" onClick={() => onChoose(false)}>
            {keep}
          </Button>
          <Button size="sm" onClick={() => onChoose(true)}>
            {use}
          </Button>
        </>
      }
    >
      {description}
    </Banner>
  );
}

/** An epic's or workspace's `PresetConflict`, over its repository. */
export function RepoConflict({
  kind,
  current,
  wanted,
  onChoose,
}: {
  kind: 'epic' | 'workspace';
  current: string;
  wanted: string;
  onChoose: (use: boolean) => void;
}) {
  const uses = current.trim() ? `uses ${current.trim()}` : 'has no repository';
  return (
    <PresetConflict
      title={`Which repository is this ${kind} for?`}
      description={`You opened New ${kind} from ${wanted}. Your unfinished ${kind} ${uses}. Everything else you entered stays.`}
      keep={current.trim() ? 'Keep repository' : 'Keep it empty'}
      use="Switch repository"
      onChoose={onChoose}
    />
  );
}

/** The key `submitKey` takes, as hints write it. */
export const SUBMIT_KEYS = 'mod+enter';

/**
 * Cmd+Enter (Ctrl+Enter) submits the form, from any field, open menus and
 * their search fields included. A capture handler (`onKeyDownCapture`), as
 * pickers take Enter with any modifier. Only a part with a submit action of
 * its own (`data-own-submit`, such as Save as profile) keeps the key.
 */
export const submitKey = (submit: () => void | Promise<void>) => (e: KeyboardEvent) => {
  if (
    isSubmitChord(e) &&
    !e.defaultPrevented &&
    !(e.target instanceof Element && e.target.closest('[data-own-submit]'))
  ) {
    e.preventDefault();
    e.stopPropagation();
    void submit();
  }
};

/** The footer's hint for `submitKey`, naming what it does. */
export function SubmitHint({ label }: { label: string }) {
  return (
    // Touch screens type no chords.
    <span data-submit-hint className="inline-flex min-h-control-md items-center gap-1 pointer-coarse:hidden">
      <KeyCap keys={SUBMIT_KEYS} />
      <Text variant="supporting">{label}</Text>
    </span>
  );
}
